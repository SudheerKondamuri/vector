// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {VectorCompetitionEscrow} from "../legacy/VectorCompetitionEscrowV2.sol";
import {CompetitionTestToken} from "./VectorCompetitionEscrowV2.t.sol";

interface VmInvariant {
    function addr(uint256 key) external returns (address);
    function sign(uint256 key, bytes32 digest) external returns (uint8, bytes32, bytes32);
    function warp(uint256 timestamp) external;
    function expectRevert() external;
    function expectRevert(bytes4 selector) external;
    function assume(bool condition) external;
}

/// A token that delivers less than requested, to prove the escrow refuses non-exact transfers.
contract FeeToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address receiver, uint256 amount) external { balanceOf[receiver] += amount; }
    function approve(address spender, uint256 amount) external returns (bool) { allowance[msg.sender][spender] = amount; return true; }
    function transfer(address receiver, uint256 amount) external returns (bool) { return transferFrom(msg.sender, receiver, amount); }
    function transferFrom(address from, address receiver, uint256 amount) public returns (bool) {
        if (msg.sender != from) allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[receiver] += amount - 1;
        return true;
    }
}

/// Payout, refund, payee, replay, stage-authority and conservation properties of the local competition escrow.
contract VectorCompetitionEscrowInvariantsTest {
    VmInvariant private constant vm = VmInvariant(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant PRIMARY_KEY = 11;
    uint256 private constant BACKUP_KEY = 12;
    VectorCompetitionEscrow private escrow;
    CompetitionTestToken private token;
    address private primary;
    address private backup;
    address private winner;

    function setUp() public {
        token = new CompetitionTestToken();
        escrow = new VectorCompetitionEscrow(address(token));
        primary = vm.addr(PRIMARY_KEY);
        backup = vm.addr(BACKUP_KEY);
        winner = vm.addr(13);
        token.mint(address(this), 1_000_000);
        token.approve(address(escrow), type(uint256).max);
    }

    function fund(bytes32 manifest, uint128 reward) private returns (bytes32) {
        return escrow.fund(manifest, reward, primary, backup, uint64(block.timestamp + 1 hours), 1 hours, 1 hours);
    }

    function decision(bytes32 id, address recipient, uint8 outcome, bytes32 artifact) private pure returns (VectorCompetitionEscrow.Resolution memory) {
        return VectorCompetitionEscrow.Resolution(id, keccak256(abi.encode("resolution", id, outcome)), artifact, recipient, outcome);
    }

    function signed(uint256 key, VectorCompetitionEscrow.Resolution memory value) private returns (uint8 v, bytes32 r, bytes32 s) {
        return vm.sign(key, escrow.resolutionDigest(value));
    }

    function refused(uint256 key, VectorCompetitionEscrow.Resolution memory value) private {
        (uint8 v, bytes32 r, bytes32 s) = signed(key, value);
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.settle(value, v, r, s);
    }

    function settleAs(uint256 key, VectorCompetitionEscrow.Resolution memory value) private {
        (uint8 v, bytes32 r, bytes32 s) = signed(key, value);
        escrow.settle(value, v, r, s);
    }

    function challengeEnd(bytes32 id) private view returns (uint64) { return escrow.getEscrow(id).challengeEnd; }

    function testFundingRejectsInvalidAgreements() public {
        uint64 end = uint64(block.timestamp + 1 hours);
        vm.expectRevert(VectorCompetitionEscrow.InvalidEscrow.selector);
        escrow.fund(keccak256("a"), 0, primary, backup, end, 1 hours, 1 hours);
        vm.expectRevert(VectorCompetitionEscrow.InvalidEscrow.selector);
        escrow.fund(bytes32(0), 1, primary, backup, end, 1 hours, 1 hours);
        vm.expectRevert(VectorCompetitionEscrow.InvalidEscrow.selector);
        escrow.fund(keccak256("a"), 1, primary, primary, end, 1 hours, 1 hours);
        vm.expectRevert(VectorCompetitionEscrow.InvalidEscrow.selector);
        escrow.fund(keccak256("a"), 1, address(this), backup, end, 1 hours, 1 hours);
        vm.expectRevert(VectorCompetitionEscrow.InvalidEscrow.selector);
        escrow.fund(keccak256("a"), 1, primary, backup, uint64(block.timestamp), 1 hours, 1 hours);
        vm.expectRevert(VectorCompetitionEscrow.InvalidEscrow.selector);
        escrow.fund(keccak256("a"), 1, primary, backup, end, 59 minutes, 1 hours);
        vm.expectRevert(VectorCompetitionEscrow.InvalidEscrow.selector);
        escrow.fund(keccak256("a"), 1, primary, backup, end, 1 hours, 31 days);
    }

    function testRejectsTokenThatDoesNotDeliverExactAmounts() public {
        FeeToken fee = new FeeToken();
        VectorCompetitionEscrow lossy = new VectorCompetitionEscrow(address(fee));
        fee.mint(address(this), 100);
        fee.approve(address(lossy), 100);
        vm.expectRevert(VectorCompetitionEscrow.IncorrectTransfer.selector);
        lossy.fund(keccak256("fee"), 10, primary, backup, uint64(block.timestamp + 1 hours), 1 hours, 1 hours);
    }

    function testBackupAuthorityReplacesPrimaryAfterFirstStage() public {
        bytes32 id = fund(keccak256("stages"), 40);
        VectorCompetitionEscrow.Resolution memory paid = decision(id, winner, 1, keccak256("artifact"));
        vm.warp(challengeEnd(id));
        (uint8 bv, bytes32 br, bytes32 bs) = signed(BACKUP_KEY, paid);
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.settle(paid, bv, br, bs); // backup cannot act during the primary stage
        vm.warp(challengeEnd(id) + 1 days);
        (uint8 pv, bytes32 pr, bytes32 ps) = signed(PRIMARY_KEY, paid);
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.settle(paid, pv, pr, ps); // primary's stage has ended
        escrow.settle(paid, bv, br, bs);
        require(token.balanceOf(winner) == 40);
        require(escrow.getEscrow(id).status == VectorCompetitionEscrow.Status.Paid);
    }

    function testAfterBothStagesOnlyTheTimeoutRefundRemains() public {
        bytes32 id = fund(keccak256("late"), 5);
        uint256 before = token.balanceOf(address(this));
        VectorCompetitionEscrow.Resolution memory paid = decision(id, winner, 1, keccak256("artifact"));
        vm.warp(challengeEnd(id) + 2 days);
        (uint8 v, bytes32 r, bytes32 s) = signed(BACKUP_KEY, paid);
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.settle(paid, v, r, s);
        escrow.refundAfterReviewerTimeout(id);
        require(token.balanceOf(address(this)) == before + 5 && token.balanceOf(winner) == 0);
        require(escrow.getEscrow(id).status == VectorCompetitionEscrow.Status.TimeoutRefunded);
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.settle(paid, v, r, s);
    }

    function testJustifiedRefundReturnsRewardOnlyToSponsorWithoutArtifact() public {
        bytes32 id = fund(keccak256("refund"), 30);
        uint256 before = token.balanceOf(address(this));
        vm.warp(challengeEnd(id));
        refused(PRIMARY_KEY, decision(id, winner, 2, bytes32(0)));
        refused(PRIMARY_KEY, decision(id, address(this), 2, keccak256("artifact")));
        settleAs(PRIMARY_KEY, decision(id, address(this), 2, bytes32(0)));
        require(token.balanceOf(address(this)) == before + 30);
        require(escrow.getEscrow(id).status == VectorCompetitionEscrow.Status.Refunded);
    }

    function testPayoutRejectsPartiesAndEmptyArtifacts() public {
        bytes32 id = fund(keccak256("payee"), 7);
        vm.warp(challengeEnd(id));
        address[5] memory forbidden = [address(0), address(escrow), address(this), primary, backup];
        for (uint256 index = 0; index < forbidden.length; index++) refused(PRIMARY_KEY, decision(id, forbidden[index], 1, keccak256("artifact")));
        refused(PRIMARY_KEY, decision(id, winner, 1, bytes32(0)));
        refused(PRIMARY_KEY, decision(id, winner, 3, keccak256("artifact")));
        settleAs(PRIMARY_KEY, decision(id, winner, 1, keccak256("artifact")));
        require(token.balanceOf(winner) == 7);
    }

    function testSignatureCannotBeReplayedAcrossEscrowsOrAltered() public {
        bytes32 first = fund(keccak256("first"), 10);
        bytes32 second = fund(keccak256("second"), 10);
        vm.warp(challengeEnd(first));
        VectorCompetitionEscrow.Resolution memory paid = decision(first, winner, 1, keccak256("artifact"));
        (uint8 v, bytes32 r, bytes32 s) = signed(PRIMARY_KEY, paid);
        // A fresh struct: memory assignment would alias `paid`.
        VectorCompetitionEscrow.Resolution memory moved = VectorCompetitionEscrow.Resolution(second, paid.resolutionHash, paid.artifactHash, paid.recipient, paid.outcome);
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.settle(moved, v, r, s);
        VectorCompetitionEscrow.Resolution memory redirected = decision(first, vm.addr(99), 1, keccak256("artifact"));
        redirected.resolutionHash = paid.resolutionHash;
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.settle(redirected, v, r, s);
        // The malleable (high-s) twin of a valid signature is refused.
        uint256 order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141;
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.settle(paid, v == 27 ? 28 : 27, r, bytes32(order - uint256(s)));
        escrow.settle(paid, v, r, s);
        require(escrow.getEscrow(second).status == VectorCompetitionEscrow.Status.Funded);
    }

    /// Conservation: whatever the rewards and outcomes, the escrow holds exactly the sum of still-funded rewards and
    /// every settled reward reaches exactly one party.
    function testFuzzConservationAcrossOutcomes(uint64 rewardA, uint64 rewardB, bool payA, bool payB) public {
        vm.assume(rewardA > 0 && rewardB > 0 && uint256(rewardA) + rewardB <= 1_000_000);
        bytes32 a = fund(keccak256("cons-a"), rewardA);
        bytes32 b = fund(keccak256("cons-b"), rewardB);
        require(token.balanceOf(address(escrow)) == uint256(rewardA) + rewardB);
        uint256 total = token.balanceOf(address(this)) + token.balanceOf(winner) + token.balanceOf(address(escrow));
        vm.warp(challengeEnd(a));
        settleAs(PRIMARY_KEY, payA ? decision(a, winner, 1, keccak256("artifact")) : decision(a, address(this), 2, bytes32(0)));
        require(token.balanceOf(address(escrow)) == rewardB);
        settleAs(PRIMARY_KEY, payB ? decision(b, winner, 1, keccak256("artifact")) : decision(b, address(this), 2, bytes32(0)));
        require(token.balanceOf(address(escrow)) == 0);
        require(token.balanceOf(winner) == (payA ? rewardA : 0) + (payB ? rewardB : 0));
        require(token.balanceOf(address(this)) + token.balanceOf(winner) == total);
    }
}
