// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {VectorCompetitionEscrow} from "../legacy/VectorCompetitionEscrowV3.sol";
import {CompetitionTestToken} from "./VectorCompetitionEscrowV2.t.sol";

interface VmV3 {
    function addr(uint256 key) external returns (address);
    function sign(uint256 key, bytes32 digest) external returns (uint8, bytes32, bytes32);
    function warp(uint256 timestamp) external;
    function expectRevert(bytes4 selector) external;
    function prank(address sender) external;
    function assume(bool condition) external;
}

/// Generation 3: objective and judgment lanes, the 72-hour recovery period, refund kinds and terminal exclusivity.
contract CompetitionEscrowV3Test {
    VmV3 private constant vm = VmV3(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant PRIMARY = 21;
    uint256 private constant BACKUP = 22;
    uint256 private constant OUTSIDER = 23;
    VectorCompetitionEscrow private escrow;
    CompetitionTestToken private token;
    address private winner;
    uint256 private nonce;

    function setUp() public {
        token = new CompetitionTestToken();
        escrow = new VectorCompetitionEscrow(address(token));
        winner = vm.addr(24);
        token.mint(address(this), 1_000_000);
        token.approve(address(escrow), type(uint256).max);
    }

    function fund(VectorCompetitionEscrow.Lane lane) private returns (bytes32 id, uint64 end) {
        id = escrow.fund(keccak256(abi.encode("manifest", nonce++)), 25, vm.addr(PRIMARY), vm.addr(BACKUP), uint64(block.timestamp + 1 hours), 1 hours, 1 hours, lane);
        end = escrow.getEscrow(id).challengeEnd;
    }

    function payment(bytes32 id) private view returns (VectorCompetitionEscrow.Resolution memory) {
        return VectorCompetitionEscrow.Resolution(id, keccak256("frozen resolution"), keccak256("artifact"), winner, 1);
    }

    function refund(bytes32 id, uint8 outcome) private view returns (VectorCompetitionEscrow.Resolution memory) {
        return VectorCompetitionEscrow.Resolution(id, keccak256("frozen resolution"), bytes32(0), address(this), outcome);
    }

    function accepts(uint256 key, VectorCompetitionEscrow.Resolution memory decision) private returns (bool) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, escrow.resolutionDigest(decision));
        try escrow.settle(decision, v, r, s) { return true; } catch { return false; }
    }

    /// Whether a signer would be accepted at `at`, without settling (each probe uses a fresh escrow).
    function probe(VectorCompetitionEscrow.Lane lane, uint64 offset, uint256 key) private returns (bool accepted) {
        (bytes32 id, uint64 end) = fund(lane);
        uint256 before = block.timestamp;
        vm.warp(end + offset);
        accepted = accepts(key, payment(id));
        vm.warp(before);
    }

    function testFundingBindsTheLaneAndRejectsNoLaneAndReplay() public {
        (bytes32 id,) = fund(VectorCompetitionEscrow.Lane.Judgment);
        require(escrow.getEscrow(id).lane == VectorCompetitionEscrow.Lane.Judgment);
        vm.expectRevert(VectorCompetitionEscrow.InvalidEscrow.selector);
        escrow.fund(keccak256("x"), 25, vm.addr(PRIMARY), vm.addr(BACKUP), uint64(block.timestamp + 1 hours), 1 hours, 1 hours, VectorCompetitionEscrow.Lane.None);
        bytes32 manifest = escrow.getEscrow(id).manifest;
        vm.expectRevert(VectorCompetitionEscrow.InvalidEscrow.selector);
        escrow.fund(manifest, 25, vm.addr(PRIMARY), vm.addr(BACKUP), uint64(block.timestamp + 1 hours), 1 hours, 1 hours, VectorCompetitionEscrow.Lane.Objective);
    }

    function testObjectiveLaneAcceptsEitherReviewerUntilTheTerminalDeadline() public {
        VectorCompetitionEscrow.Lane lane = VectorCompetitionEscrow.Lane.Objective;
        uint64[5] memory inside = [uint64(0), 1 days - 1, 1 days, 2 days + 12 hours, 5 days - 1];
        for (uint256 i = 0; i < inside.length; i++) {
            require(probe(lane, inside[i], PRIMARY) && probe(lane, inside[i], BACKUP), "either reviewer");
            require(!probe(lane, inside[i], OUTSIDER), "never an outsider");
        }
        require(!probe(lane, 5 days, PRIMARY) && !probe(lane, 5 days, BACKUP), "closed at the terminal deadline");
    }

    function testObjectiveLaneRejectsSettlementBeforeTheChallengeWindowCloses() public {
        (bytes32 id, uint64 end) = fund(VectorCompetitionEscrow.Lane.Objective);
        vm.warp(end - 1);
        require(!accepts(PRIMARY, payment(id)) && !accepts(BACKUP, payment(id)));
    }

    function testJudgmentLaneHasExactlyOneAuthorityAtEveryBoundary() public {
        VectorCompetitionEscrow.Lane lane = VectorCompetitionEscrow.Lane.Judgment;
        // offset, primary allowed, backup allowed
        uint64[9] memory at = [uint64(0), 1 days - 1, 1 days, 2 days - 1, 2 days, 2 days + 36 hours - 1, 2 days + 36 hours, 5 days - 1, 5 days];
        bool[9] memory primaryTurn = [true, true, false, false, true, true, false, false, false];
        bool[9] memory backupTurn = [false, false, true, true, false, false, true, true, false];
        for (uint256 i = 0; i < at.length; i++) {
            require(probe(lane, at[i], PRIMARY) == primaryTurn[i], "primary turn");
            require(probe(lane, at[i], BACKUP) == backupTurn[i], "backup turn");
            require(!(primaryTurn[i] && backupTurn[i]), "never two discretionary authorities");
        }
    }

    function testAuthorityViewMatchesSettlement() public {
        (bytes32 id, uint64 end) = fund(VectorCompetitionEscrow.Lane.Judgment);
        (address only, bool either) = escrow.authorityAt(id, end + 2 days + 1);
        require(only == vm.addr(PRIMARY) && !either);
        (only, either) = escrow.authorityAt(id, end + 5 days);
        require(only == address(0) && !either);
        (bytes32 objective, uint64 objectiveEnd) = fund(VectorCompetitionEscrow.Lane.Objective);
        (only, either) = escrow.authorityAt(objective, objectiveEnd + 3 days);
        require(only == address(0) && either);
    }

    function testALateSignatureBecomesExecutableAgainInItsSignersRecoveryTurn() public {
        (bytes32 id, uint64 end) = fund(VectorCompetitionEscrow.Lane.Judgment);
        VectorCompetitionEscrow.Resolution memory decision = payment(id);
        vm.warp(end + 1 days - 1); // the primary signs in its last second; nobody executes it in time
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(PRIMARY, escrow.resolutionDigest(decision));
        vm.warp(end + 1 days);
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.settle(decision, v, r, s);
        vm.warp(end + 2 days); // the same signature, in the primary's recovery turn, executed by anyone
        vm.prank(vm.addr(99));
        escrow.settle(decision, v, r, s);
        require(token.balanceOf(winner) == 25 && escrow.getEscrow(id).status == VectorCompetitionEscrow.Status.Paid);
    }

    function testRefundKindsAreDistinctAndOnlyReachTheSponsor() public {
        (bytes32 noWinner, uint64 end) = fund(VectorCompetitionEscrow.Lane.Objective);
        (bytes32 unresolved,) = fund(VectorCompetitionEscrow.Lane.Objective);
        (bytes32 misdirected,) = fund(VectorCompetitionEscrow.Lane.Objective);
        vm.warp(end);
        require(accepts(PRIMARY, refund(noWinner, 2)));
        require(escrow.getEscrow(noWinner).status == VectorCompetitionEscrow.Status.Refunded);
        require(accepts(BACKUP, refund(unresolved, 3)));
        require(escrow.getEscrow(unresolved).status == VectorCompetitionEscrow.Status.UnresolvedRefunded);
        VectorCompetitionEscrow.Resolution memory toWinner = refund(misdirected, 3);
        toWinner.recipient = winner;
        require(!accepts(PRIMARY, toWinner), "a refund goes only to the sponsor");
        VectorCompetitionEscrow.Resolution memory withArtifact = refund(misdirected, 3);
        withArtifact.artifactHash = keccak256("artifact");
        require(!accepts(PRIMARY, withArtifact), "a refund names no artifact");
        require(!accepts(PRIMARY, refund(misdirected, 4)), "no other outcome codes");
    }

    function testPaymentCannotGoToTheSponsorOrAReviewer() public {
        (bytes32 id, uint64 end) = fund(VectorCompetitionEscrow.Lane.Objective);
        vm.warp(end);
        address[3] memory forbidden = [address(this), vm.addr(PRIMARY), vm.addr(BACKUP)];
        for (uint256 i = 0; i < forbidden.length; i++) {
            VectorCompetitionEscrow.Resolution memory decision = payment(id);
            decision.recipient = forbidden[i];
            require(!accepts(PRIMARY, decision));
        }
    }

    function testTimeoutRefundOpensExactlyAtTheTerminalDeadlineAndExcludesPayment() public {
        (bytes32 id, uint64 end) = fund(VectorCompetitionEscrow.Lane.Judgment);
        VectorCompetitionEscrow.Resolution memory decision = payment(id);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(BACKUP, escrow.resolutionDigest(decision));
        vm.warp(end + 5 days - 1);
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.refundAfterAuthorizationTimeout(id);
        vm.warp(end + 5 days);
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.settle(decision, v, r, s);
        vm.prank(vm.addr(98));
        escrow.refundAfterAuthorizationTimeout(id);
        require(token.balanceOf(address(this)) == 1_000_000 && token.balanceOf(address(escrow)) == 0);
        require(escrow.getEscrow(id).status == VectorCompetitionEscrow.Status.TimeoutRefunded);
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.refundAfterAuthorizationTimeout(id);
    }

    function testSettlementInTheLastSecondPreventsTheTimeoutRefund() public {
        (bytes32 id, uint64 end) = fund(VectorCompetitionEscrow.Lane.Judgment);
        vm.warp(end + 5 days - 1);
        require(accepts(BACKUP, payment(id)));
        vm.warp(end + 5 days);
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.refundAfterAuthorizationTimeout(id);
    }

    function testSignaturesDoNotReplayAcrossEscrowsOrGenerations() public {
        (bytes32 first, uint64 end) = fund(VectorCompetitionEscrow.Lane.Objective);
        (bytes32 second,) = fund(VectorCompetitionEscrow.Lane.Objective);
        vm.warp(end);
        VectorCompetitionEscrow.Resolution memory decision = payment(first);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(PRIMARY, escrow.resolutionDigest(decision));
        decision.escrowId = second;
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.settle(decision, v, r, s);
        // A signature over the generation 2 domain (version "1") is not a generation 3 authorization.
        VectorCompetitionEscrow.Resolution memory original = payment(first);
        bytes32 legacyDomain = keccak256(abi.encode(keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("Vector Competition"), keccak256("1"), block.chainid, address(escrow)));
        bytes32 legacyDigest = keccak256(abi.encodePacked("\x19\x01", legacyDomain, keccak256(abi.encode(
            keccak256("Resolution(bytes32 escrowId,bytes32 resolutionHash,bytes32 artifactHash,address recipient,uint8 outcome)"),
            original.escrowId, original.resolutionHash, original.artifactHash, original.recipient, original.outcome))));
        (v, r, s) = vm.sign(PRIMARY, legacyDigest);
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.settle(original, v, r, s);
        require(accepts(PRIMARY, original));
        require(!accepts(BACKUP, original), "one terminal outcome");
    }

    function testHighSMalleableSignaturesAreRejected() public {
        (bytes32 id, uint64 end) = fund(VectorCompetitionEscrow.Lane.Objective);
        vm.warp(end);
        VectorCompetitionEscrow.Resolution memory decision = payment(id);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(PRIMARY, escrow.resolutionDigest(decision));
        uint256 n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141;
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.settle(decision, v == 27 ? 28 : 27, r, bytes32(n - uint256(s)));
    }

    /// Fuzz: settlement succeeds exactly when the reference authority model allows the signer at that time.
    function testFuzzAuthorityMatchesModel(uint64 offset, uint8 signerChoice, bool objective) public {
        offset = offset % (6 days);
        uint256 key = [PRIMARY, BACKUP, OUTSIDER][signerChoice % 3];
        VectorCompetitionEscrow.Lane lane = objective ? VectorCompetitionEscrow.Lane.Objective : VectorCompetitionEscrow.Lane.Judgment;
        bool expected;
        if (offset < 5 days && key != OUTSIDER) {
            if (objective) expected = true;
            else {
                bool primaryTurn = offset < 1 days || (offset >= 2 days && offset < 2 days + 36 hours);
                expected = primaryTurn ? key == PRIMARY : key == BACKUP;
            }
        }
        require(probe(lane, offset, key) == expected);
    }
}

/// Drives generation 3 escrows through funding, time, settlement of every kind and the timeout refund in any order.
contract CompetitionEscrowV3Handler {
    VmV3 private constant vm = VmV3(address(uint160(uint256(keccak256("hevm cheat code")))));
    VectorCompetitionEscrow public immutable escrow;
    CompetitionTestToken public immutable token;
    address public immutable winner;
    bytes32[] public ids;
    uint256 public minted;
    uint256 public terminalCalls;
    bool public violation;

    constructor(VectorCompetitionEscrow escrow_, CompetitionTestToken token_) {
        escrow = escrow_;
        token = token_;
        winner = vm.addr(24);
    }

    function count() external view returns (uint256) { return ids.length; }

    function fund(uint64 reward, bool objective) external {
        reward = 1 + reward % 1_000_000;
        token.mint(address(this), reward);
        minted += reward;
        token.approve(address(escrow), reward);
        ids.push(escrow.fund(keccak256(abi.encode(ids.length)), reward, vm.addr(21), vm.addr(22), uint64(block.timestamp + 1 hours), 1 hours, 1 hours,
            objective ? VectorCompetitionEscrow.Lane.Objective : VectorCompetitionEscrow.Lane.Judgment));
    }

    function advance(uint32 seconds_) external { vm.warp(block.timestamp + seconds_ % 40 hours); }

    function settle(uint256 index, uint8 outcome, bool backupSigns) external {
        if (ids.length == 0) return;
        bytes32 id = ids[index % ids.length];
        outcome = 1 + outcome % 3;
        VectorCompetitionEscrow.Resolution memory decision = outcome == 1
            ? VectorCompetitionEscrow.Resolution(id, keccak256("r"), keccak256("a"), winner, 1)
            : VectorCompetitionEscrow.Resolution(id, keccak256("r"), bytes32(0), address(this), outcome);
        VectorCompetitionEscrow.Status before = escrow.getEscrow(id).status;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(backupSigns ? 22 : 21, escrow.resolutionDigest(decision));
        try escrow.settle(decision, v, r, s) {
            terminalCalls++;
            if (before != VectorCompetitionEscrow.Status.Funded) violation = true;
        } catch {}
    }

    function timeout(uint256 index) external {
        if (ids.length == 0) return;
        bytes32 id = ids[index % ids.length];
        VectorCompetitionEscrow.Escrow memory record = escrow.getEscrow(id);
        try escrow.refundAfterAuthorizationTimeout(id) {
            terminalCalls++;
            if (record.status != VectorCompetitionEscrow.Status.Funded || block.timestamp < record.challengeEnd + 5 days) violation = true;
        } catch {}
    }
}

contract CompetitionEscrowV3Invariants {
    CompetitionEscrowV3Handler private handler;
    VectorCompetitionEscrow private escrow;
    CompetitionTestToken private token;

    function setUp() public {
        token = new CompetitionTestToken();
        escrow = new VectorCompetitionEscrow(address(token));
        handler = new CompetitionEscrowV3Handler(escrow, token);
    }

    function targetContracts() public view returns (address[] memory targets) {
        targets = new address[](1);
        targets[0] = address(handler);
    }

    /// Every token minted is in the escrow (funded) or delivered exactly once; nothing is created or lost.
    function invariantConservationAndOneTerminalOutcome() public view {
        require(!handler.violation());
        uint256 held;
        uint256 terminal;
        for (uint256 i = 0; i < handler.count(); i++) {
            VectorCompetitionEscrow.Escrow memory record = escrow.getEscrow(handler.ids(i));
            if (record.status == VectorCompetitionEscrow.Status.Funded) held += record.reward;
            else terminal++;
        }
        require(token.balanceOf(address(escrow)) == held);
        require(held + token.balanceOf(handler.winner()) + token.balanceOf(address(handler)) == handler.minted());
        require(terminal == handler.terminalCalls());
    }
}
