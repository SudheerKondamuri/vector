// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {VectorCompetitionEscrow} from "../legacy/VectorCompetitionEscrowV2.sol";

interface VmCompetition {
    function addr(uint256 key) external returns (address);
    function sign(uint256 key, bytes32 digest) external returns (uint8, bytes32, bytes32);
    function warp(uint256 timestamp) external;
    function expectRevert() external;
    function chainId(uint256 newChainId) external;
    function prank(address sender) external;
}

contract CompetitionTestToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address receiver, uint256 amount) external { balanceOf[receiver] += amount; }
    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }
    function transfer(address receiver, uint256 amount) external virtual returns (bool) {
        return transferFrom(msg.sender, receiver, amount);
    }
    function transferFrom(address from, address receiver, uint256 amount) public returns (bool) {
        if (msg.sender != from) allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[receiver] += amount;
        return true;
    }
}

contract VectorCompetitionEscrowTest {
    VmCompetition private constant vm = VmCompetition(address(uint160(uint256(keccak256("hevm cheat code")))));
    VectorCompetitionEscrow private escrow;
    CompetitionTestToken private token;
    address private primary;
    address private backup;
    address private recipient;
    bytes32 private constant AGREEMENT = keccak256("immutable agreement");

    function setUp() public {
        token = new CompetitionTestToken();
        escrow = new VectorCompetitionEscrow(address(token));
        primary = vm.addr(1);
        backup = vm.addr(2);
        recipient = vm.addr(3);
        token.mint(address(this), 100);
        token.approve(address(escrow), 100);
    }

    function fund() private returns (bytes32 id) {
        id = escrow.fund(AGREEMENT, 25, primary, backup, uint64(block.timestamp + 1 hours), 1 hours, 1 hours);
        require(id == keccak256(abi.encode(address(this), AGREEMENT)));
        require(token.balanceOf(address(escrow)) == 25);
    }

    function testFundingLocksExactRewardAndRejectsReplay() public {
        fund();
        vm.expectRevert();
        escrow.fund(AGREEMENT, 25, primary, backup, uint64(block.timestamp + 1 hours), 1 hours, 1 hours);
    }

    function testOnlyStageSignerCanPayWinnerAfterChallenge() public {
        bytes32 id = fund();
        VectorCompetitionEscrow.Resolution memory decision = VectorCompetitionEscrow.Resolution(
            id, keccak256("resolution"), keccak256("artifact"), recipient, 1
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(1, escrow.resolutionDigest(decision));
        vm.expectRevert();
        escrow.settle(decision, v, r, s);
        vm.warp(block.timestamp + 3 hours);
        (uint8 wrongV, bytes32 wrongR, bytes32 wrongS) = vm.sign(2, escrow.resolutionDigest(decision));
        vm.expectRevert();
        escrow.settle(decision, wrongV, wrongR, wrongS);
        escrow.settle(decision, v, r, s);
        require(token.balanceOf(recipient) == 25);
        vm.expectRevert();
        escrow.settle(decision, v, r, s);
    }

    function signedPayment(bytes32 id, uint256 key) private returns (VectorCompetitionEscrow.Resolution memory decision, uint8 v, bytes32 r, bytes32 s) {
        decision = VectorCompetitionEscrow.Resolution(id, keccak256("resolution"), keccak256("artifact"), recipient, 1);
        (v, r, s) = vm.sign(key, escrow.resolutionDigest(decision));
    }

    function testTimeoutRefundOpensExactlyWhenBackupAuthorityEnds() public {
        uint256 start = block.timestamp;
        bytes32 id = fund();
        uint256 challengeEnd = start + 3 hours;
        (VectorCompetitionEscrow.Resolution memory decision, uint8 v, bytes32 r, bytes32 s) = signedPayment(id, 2);
        vm.warp(challengeEnd + 2 days - 1);
        vm.expectRevert();
        escrow.refundAfterReviewerTimeout(id); // the backup can still settle
        vm.warp(challengeEnd + 2 days);
        vm.expectRevert();
        escrow.settle(decision, v, r, s); // backup authority has ended at the same instant
        vm.prank(vm.addr(9)); // any account may trigger the refund; the reward still goes to the sponsor
        escrow.refundAfterReviewerTimeout(id);
        require(token.balanceOf(address(this)) == 100);
        require(token.balanceOf(vm.addr(9)) == 0 && token.balanceOf(address(escrow)) == 0);
        require(escrow.getEscrow(id).status == VectorCompetitionEscrow.Status.TimeoutRefunded);
        vm.expectRevert();
        escrow.refundAfterReviewerTimeout(id); // no duplicate settlement
    }

    function testBackupSettlementAtLastSecondPreventsTimeoutRefund() public {
        uint256 start = block.timestamp;
        bytes32 id = fund();
        (VectorCompetitionEscrow.Resolution memory decision, uint8 v, bytes32 r, bytes32 s) = signedPayment(id, 2);
        vm.warp(start + 3 hours + 2 days - 1);
        escrow.settle(decision, v, r, s);
        require(token.balanceOf(recipient) == 25);
        vm.warp(start + 3 hours + 2 days);
        vm.expectRevert();
        escrow.refundAfterReviewerTimeout(id);
    }

    function testTimeoutRefundRejectsUnknownEscrow() public {
        vm.warp(block.timestamp + 400 days);
        vm.expectRevert();
        escrow.refundAfterReviewerTimeout(keccak256("missing"));
    }

    function testDeploysOnlyOnLocalOrBaseSepolia() public {
        vm.chainId(84532);
        new VectorCompetitionEscrow(address(token));
        vm.chainId(8453); // Base mainnet
        vm.expectRevert();
        new VectorCompetitionEscrow(address(token));
        vm.chainId(1);
        vm.expectRevert();
        new VectorCompetitionEscrow(address(token));
        vm.chainId(31337);
    }
}
