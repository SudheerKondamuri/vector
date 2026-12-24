// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {VectorCompetitionEscrow} from "../src/VectorCompetitionEscrow.sol";
import {CompetitionTestToken} from "./VectorCompetitionEscrowV2.t.sol";

interface VmV4 {
    function snapshotState() external returns (uint256);
    function revertToState(uint256 id) external returns (bool);
    function addr(uint256 key) external returns (address);
    function sign(uint256 key, bytes32 digest) external returns (uint8, bytes32, bytes32);
    function warp(uint256 timestamp) external;
    function expectRevert(bytes4 selector) external;
    function expectRevert() external;
    function prank(address sender) external;
    function chainId(uint256 id) external;
}

/// Refuses to pay one address, like a token with a block list, and can call back into the escrow while it pays.
contract HostileToken is CompetitionTestToken {
    address public refused;
    address private target;
    bytes private data;
    bool public reentered;

    function refuse(address receiver) external { refused = receiver; }
    function callBack(address target_, bytes calldata data_) external { target = target_; data = data_; }

    function transfer(address receiver, uint256 amount) external override returns (bool) {
        require(receiver != refused, "refused");
        if (target != address(0)) (reentered,) = target.call(data);
        return transferFrom(msg.sender, receiver, amount);
    }
}

/// What every generation 4 test shares: keys, funding, signing.
abstract contract EscrowV4Base {
    VmV4 internal constant vm = VmV4(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 internal constant PRIMARY = 31;
    uint256 internal constant BACKUP = 32;
    uint256 internal constant ATTESTOR = 33;
    uint256 internal constant SPONSOR = 34;
    uint256 internal constant OUTSIDER = 35;
    uint256 internal constant WINNER = 36;
    VectorCompetitionEscrow.Lane internal constant OBJECTIVE = VectorCompetitionEscrow.Lane.Objective;
    VectorCompetitionEscrow.Lane internal constant JUDGMENT = VectorCompetitionEscrow.Lane.Judgment;
    enum Kind { Resolution, Proposal, Release }
    VectorCompetitionEscrow internal escrow;
    CompetitionTestToken internal token;
    address internal winner;
    address internal sponsor;
    uint256 internal nonce;

    function prepare(CompetitionTestToken token_) internal {
        token = token_;
        escrow = new VectorCompetitionEscrow(address(token));
        winner = vm.addr(WINNER);
        sponsor = vm.addr(SPONSOR);
        token.mint(sponsor, 1_000_000);
        vm.prank(sponsor);
        token.approve(address(escrow), type(uint256).max);
    }

    function terms(VectorCompetitionEscrow.Lane lane, bool reviewed, bool attested, bool exclusive) internal returns (VectorCompetitionEscrow.Terms memory) {
        return VectorCompetitionEscrow.Terms(keccak256(abi.encode("manifest", nonce++)), 25, reviewed ? vm.addr(PRIMARY) : address(0),
            reviewed ? vm.addr(BACKUP) : address(0), attested ? vm.addr(ATTESTOR) : address(0), uint64(block.timestamp + 1 hours), 1 hours, 1 hours, lane, exclusive);
    }

    function fund(VectorCompetitionEscrow.Terms memory agreed) internal returns (bytes32 id, uint64 end) {
        vm.prank(sponsor);
        id = escrow.fund(agreed);
        end = escrow.getEscrow(id).challengeEnd;
    }

    function open(VectorCompetitionEscrow.Lane lane, bool reviewed, bool attested) internal returns (bytes32 id, uint64 end) {
        return fund(terms(lane, reviewed, attested, false));
    }

    function payment(bytes32 id) internal view returns (VectorCompetitionEscrow.Resolution memory) {
        return VectorCompetitionEscrow.Resolution(id, keccak256("frozen"), keccak256("artifact"), winner, 1);
    }

    function refund(bytes32 id, uint8 outcome) internal view returns (VectorCompetitionEscrow.Resolution memory) {
        return VectorCompetitionEscrow.Resolution(id, keccak256("frozen"), bytes32(0), sponsor, outcome);
    }

    function sign(uint256 key, Kind kind, VectorCompetitionEscrow.Resolution memory decision) internal returns (uint8, bytes32, bytes32) {
        return vm.sign(key, kind == Kind.Resolution ? escrow.resolutionDigest(decision) : kind == Kind.Proposal ? escrow.proposalDigest(decision) : escrow.releaseDigest(decision));
    }

    function settles(uint256 key, VectorCompetitionEscrow.Resolution memory decision) internal returns (bool) {
        (uint8 v, bytes32 r, bytes32 s) = sign(key, Kind.Resolution, decision);
        try escrow.settle(decision, v, r, s) { return true; } catch { return false; }
    }

    function proposes(uint256 key, VectorCompetitionEscrow.Resolution memory decision) internal returns (bool) {
        (uint8 v, bytes32 r, bytes32 s) = sign(key, Kind.Proposal, decision);
        try escrow.propose(decision, v, r, s) { return true; } catch { return false; }
    }

    function executes(VectorCompetitionEscrow.Resolution memory decision) internal returns (bool) {
        try escrow.execute(decision) { return true; } catch { return false; }
    }

    function releases(uint256 first, uint256 second, VectorCompetitionEscrow.Resolution memory decision) internal returns (bool) {
        (uint8 v, bytes32 r, bytes32 s) = sign(first, Kind.Release, decision);
        (uint8 v2, bytes32 r2, bytes32 s2) = sign(second, Kind.Release, decision);
        try escrow.release(decision, v, r, s, v2, r2, s2) { return true; } catch { return false; }
    }

    function retires(uint256 key, bytes32 id) internal returns (bool) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, escrow.retirementDigest(id));
        try escrow.retireAttestor(id, v, r, s) { return true; } catch { return false; }
    }

    function refunds(bytes32 id) internal returns (bool) {
        try escrow.refundAfterTimeout(id) { return true; } catch { return false; }
    }

    function status(bytes32 id) internal view returns (VectorCompetitionEscrow.Status) { return escrow.getEscrow(id).status; }
}

/// Generation 4: proposals that stand unless a reviewer decides, release by two signatures, and retiring the attestor.
contract CompetitionEscrowV4Test is EscrowV4Base {
    function setUp() public { prepare(new CompetitionTestToken()); }

    // ── Funding ──────────────────────────────────────────────────────────────────────────────────────────────────────

    function refusedTerms(VectorCompetitionEscrow.Terms memory agreed) private {
        vm.prank(sponsor);
        try escrow.fund(agreed) { revert("these terms must be refused"); } catch (bytes memory reason) {
            require(bytes4(reason) == VectorCompetitionEscrow.InvalidEscrow.selector, "refused for another reason");
        }
    }

    function testFundingAcceptsOnlyAgreementsSomebodyCanSettle() public {
        VectorCompetitionEscrow.Terms memory agreed = terms(OBJECTIVE, true, true, true);
        (bytes32 id,) = fund(agreed);
        VectorCompetitionEscrow.Escrow memory record = escrow.getEscrow(id);
        require(record.sponsor == sponsor && record.manifest == agreed.manifest && record.reward == 25 && record.primary == vm.addr(PRIMARY)
            && record.backup == vm.addr(BACKUP) && record.attestor == vm.addr(ATTESTOR) && record.submissionEnd == agreed.submissionEnd
            && record.challengeEnd == agreed.submissionEnd + 2 hours && record.lane == OBJECTIVE && record.exclusive
            && record.status == VectorCompetitionEscrow.Status.Funded && record.readyAt == 0 && record.proposal == bytes32(0));
        refusedTerms(agreed); // the same agreement twice
        fund(terms(OBJECTIVE, false, true, false)); // no reviewers, an attestor
        fund(terms(OBJECTIVE, true, false, false)); // no attestor, as in generation 3
        fund(terms(JUDGMENT, true, false, false));
        refusedTerms(terms(OBJECTIVE, false, false, false)); // nobody could ever settle
        refusedTerms(terms(JUDGMENT, false, true, false)); // judgment needs people
        refusedTerms(terms(VectorCompetitionEscrow.Lane.None, true, true, false));
        for (uint256 i = 0; i < 13; i++) {
            agreed = terms(OBJECTIVE, true, true, false);
            if (i == 0) agreed.manifest = bytes32(0);
            if (i == 1) agreed.reward = 0;
            if (i == 2) agreed.primary = address(0); // one reviewer is not enough
            if (i == 3) agreed.backup = address(0);
            if (i == 4) agreed.backup = agreed.primary;
            if (i == 5) agreed.primary = sponsor;
            if (i == 6) agreed.attestor = sponsor;
            if (i == 7) agreed.attestor = agreed.primary;
            if (i == 8) agreed.attestor = agreed.backup;
            if (i == 9) agreed.submissionEnd = uint64(block.timestamp);
            if (i == 10) agreed.reviewSeconds = 1 hours - 1;
            if (i == 11) agreed.challengeSeconds = 30 days + 1;
            if (i == 12) agreed.submissionEnd = type(uint64).max;
            refusedTerms(agreed);
        }
        require(token.balanceOf(address(escrow)) == 100);
    }

    // ── Reviewers, as before ─────────────────────────────────────────────────────────────────────────────────────────

    /// Reviewer turns equal generation 3 when nothing was proposed.
    function testFuzzReviewerTurnsMatchTheModel(uint64 offset, uint8 signerChoice, bool objective, bool reviewed) public {
        offset = offset % 6 days;
        uint256 key = [PRIMARY, BACKUP, OUTSIDER, ATTESTOR, SPONSOR][signerChoice % 5];
        if (!objective) reviewed = true;
        (bytes32 id, uint64 end) = open(objective ? OBJECTIVE : JUDGMENT, reviewed, true);
        bool primaryTurn = offset < 1 days || (offset >= 2 days && offset < 2 days + 36 hours);
        bool expected = reviewed && offset < 5 days && (key == PRIMARY ? objective || primaryTurn : key == BACKUP && (objective || !primaryTurn));
        vm.warp(end + offset);
        require(settles(key, payment(id)) == expected);
    }

    function testReviewersCannotSettleBeforeTheChallengeWindowEnds() public {
        (bytes32 id, uint64 end) = open(OBJECTIVE, true, true);
        vm.warp(end - 1);
        require(!settles(PRIMARY, payment(id)) && !proposes(ATTESTOR, payment(id)));
        vm.warp(end);
        require(settles(PRIMARY, payment(id)));
    }

    // ── Proposals ────────────────────────────────────────────────────────────────────────────────────────────────────

    function testTheWinnerIsPaidWhenEverybodyElseIsSilent() public {
        (bytes32 id, uint64 end) = open(OBJECTIVE, true, true);
        VectorCompetitionEscrow.Resolution memory decision = payment(id);
        (uint8 v, bytes32 r, bytes32 s) = sign(ATTESTOR, Kind.Proposal, decision);
        vm.warp(end);
        vm.prank(winner); // the participant sends what the attestor signed
        escrow.propose(decision, v, r, s);
        require(escrow.getEscrow(id).readyAt == end + 2 days);
        vm.warp(end + 2 days - 1);
        require(!executes(decision), "it waits 48 hours");
        vm.warp(end + 2 days);
        vm.prank(vm.addr(99));
        escrow.execute(decision);
        require(token.balanceOf(winner) == 25 && status(id) == VectorCompetitionEscrow.Status.Paid);
        require(!executes(decision) && !settles(PRIMARY, decision) && !refunds(id), "one end");
    }

    function testAnAgreementWithoutReviewersPaysAndRefunds() public {
        for (uint8 outcome = 1; outcome <= 3; outcome++) {
            (bytes32 id, uint64 end) = open(OBJECTIVE, false, true);
            VectorCompetitionEscrow.Resolution memory decision = outcome == 1 ? payment(id) : refund(id, outcome);
            vm.warp(end + 4 days);
            require(!settles(PRIMARY, decision) && proposes(ATTESTOR, decision));
            vm.warp(end + 6 days);
            require(!refunds(id), "a proposal keeps the timeout refund away");
            require(executes(decision));
            require(uint8(status(id)) == [2, 3, 5][outcome - 1]);
        }
        require(token.balanceOf(winner) == 25 && token.balanceOf(sponsor) == 1_000_000 - 25);
    }

    function testAReviewerDecidesDifferentlyWhileAProposalWaits() public {
        (bytes32 id, uint64 end) = open(OBJECTIVE, true, true);
        VectorCompetitionEscrow.Resolution memory forged = payment(id);
        forged.recipient = vm.addr(77);
        vm.warp(end + 5 days - 1); // the last moment, so that the turns would end before the wait does
        require(proposes(ATTESTOR, forged));
        vm.warp(end + 7 days - 2);
        require(settles(PRIMARY, payment(id)));
        vm.warp(end + 7 days);
        require(!executes(forged) && token.balanceOf(winner) == 25 && token.balanceOf(vm.addr(77)) == 0);
    }

    /// Whenever a proposal is made, a reviewer has authority during its whole wait.
    function testFuzzEveryWaitingProposalCanBeOverruled(uint64 proposedAt, uint64 waited, bool objective) public {
        proposedAt = proposedAt % 5 days;
        waited = waited % 2 days;
        (bytes32 id, uint64 end) = open(objective ? OBJECTIVE : JUDGMENT, true, true);
        vm.warp(end + proposedAt);
        require(proposes(ATTESTOR, payment(id)));
        vm.warp(end + proposedAt + waited);
        (address only, bool either) = escrow.authorityAt(id, uint64(block.timestamp));
        require(objective ? either && only == address(0) : !either && only != address(0));
        require(settles(either || only == vm.addr(PRIMARY) ? PRIMARY : BACKUP, refund(id, 2)));
        require(token.balanceOf(sponsor) == 1_000_000);
    }

    function testReviewerTurnsEndWhenALateProposalBecomesExecutable() public {
        (bytes32 id, uint64 end) = open(OBJECTIVE, true, true);
        vm.warp(end + 5 days - 1);
        require(proposes(ATTESTOR, payment(id)));
        vm.warp(end + 7 days - 1);
        require(!settles(PRIMARY, refund(id, 2)), "the turns ended with the wait");
        require(executes(payment(id)));
    }

    function testOnlyTheProposerOfTheAgreementProposes() public {
        // lane, attested, signer, outcome -> allowed
        for (uint256 i = 0; i < 2 * 2 * 5 * 3; i++) {
            bool objective = i % 2 == 0;
            bool attested = (i / 2) % 2 == 0;
            uint256 key = [ATTESTOR, SPONSOR, PRIMARY, OUTSIDER, WINNER][(i / 4) % 5];
            uint8 outcome = uint8(1 + i / 20);
            (bytes32 id, uint64 end) = open(objective ? OBJECTIVE : JUDGMENT, true, attested);
            bool expected = attested ? key == ATTESTOR : key == SPONSOR && !objective && outcome == 1;
            uint256 before = block.timestamp;
            vm.warp(end);
            require(proposes(key, outcome == 1 ? payment(id) : refund(id, outcome)) == expected, "proposer");
            vm.warp(before);
        }
    }

    function testTheFirstProposalStandsAndMustBeExecutedExactly() public {
        (bytes32 id, uint64 end) = open(JUDGMENT, true, false);
        vm.warp(end);
        require(!executes(payment(id)), "nothing was proposed");
        require(proposes(SPONSOR, payment(id)));
        VectorCompetitionEscrow.Resolution memory other = payment(id);
        other.recipient = vm.addr(77);
        require(!proposes(SPONSOR, other) && !proposes(SPONSOR, payment(id)), "a sponsor cannot take an acceptance back");
        vm.warp(end + 2 days);
        require(!executes(other));
        other = payment(id);
        other.resolutionHash = keccak256("another");
        require(!executes(other));
        require(executes(payment(id)));
    }

    function testProposalsCloseWithTheTerminalDeadline() public {
        (bytes32 id, uint64 end) = open(OBJECTIVE, false, true);
        vm.warp(end + 5 days);
        require(!proposes(ATTESTOR, payment(id)) && refunds(id));
        require(status(id) == VectorCompetitionEscrow.Status.TimeoutRefunded && token.balanceOf(sponsor) == 1_000_000);
    }

    function testProposalsNameOnlyAllowedRecipients() public {
        (bytes32 id, uint64 end) = open(OBJECTIVE, true, true);
        vm.warp(end);
        address[7] memory forbidden = [address(0), address(escrow), address(token), sponsor, vm.addr(PRIMARY), vm.addr(BACKUP), vm.addr(ATTESTOR)];
        VectorCompetitionEscrow.Resolution memory decision;
        for (uint256 i = 0; i < forbidden.length; i++) {
            decision = payment(id);
            decision.recipient = forbidden[i];
            require(!proposes(ATTESTOR, decision) && !settles(PRIMARY, decision));
        }
        decision = payment(id);
        decision.artifactHash = bytes32(0);
        require(!proposes(ATTESTOR, decision), "a payment names the accepted work");
        decision = payment(id);
        decision.resolutionHash = bytes32(0);
        require(!proposes(ATTESTOR, decision));
        decision = refund(id, 2);
        decision.recipient = winner;
        require(!proposes(ATTESTOR, decision), "a refund goes to the sponsor");
        decision = refund(id, 3);
        decision.artifactHash = keccak256("artifact");
        require(!proposes(ATTESTOR, decision) && !proposes(ATTESTOR, refund(id, 4)) && !proposes(ATTESTOR, refund(id, 0)));
    }

    // ── A token that refuses the recipient ───────────────────────────────────────────────────────────────────────────

    function testARefusedRecipientCannotLockTheReward() public {
        HostileToken hostile = new HostileToken();
        prepare(hostile);
        hostile.refuse(winner);
        (bytes32 id, uint64 end) = open(OBJECTIVE, false, true);
        vm.warp(end);
        require(proposes(ATTESTOR, payment(id)));
        vm.warp(end + 2 days);
        require(!executes(payment(id)));
        vm.warp(end + 32 days - 1);
        require(!refunds(id) && escrow.refundOpensAt(id) == end + 32 days);
        vm.warp(end + 32 days);
        require(refunds(id) && token.balanceOf(sponsor) == 1_000_000 && token.balanceOf(address(escrow)) == 0);
    }

    function testATokenCannotReenter() public {
        HostileToken hostile = new HostileToken();
        prepare(hostile);
        (bytes32 id, uint64 end) = open(OBJECTIVE, false, true);
        (bytes32 other,) = open(OBJECTIVE, false, true);
        vm.warp(end);
        require(proposes(ATTESTOR, payment(id)) && proposes(ATTESTOR, payment(other)));
        vm.warp(end + 2 days);
        hostile.callBack(address(escrow), abi.encodeCall(escrow.execute, (payment(other))));
        require(executes(payment(id)) && !hostile.reentered() && status(other) == VectorCompetitionEscrow.Status.Funded);
    }

    // ── Release ──────────────────────────────────────────────────────────────────────────────────────────────────────

    function testReleaseNeedsBothSignaturesAndAnExclusiveAgreement() public {
        (bytes32 id,) = fund(terms(JUDGMENT, true, true, true));
        require(!releases(SPONSOR, SPONSOR, payment(id)) && !releases(ATTESTOR, ATTESTOR, payment(id)) && !releases(ATTESTOR, SPONSOR, payment(id))
            && !releases(SPONSOR, PRIMARY, payment(id)) && !releases(PRIMARY, ATTESTOR, payment(id)));
        fund(terms(JUDGMENT, true, true, true)); // another reward that a repeated release could take
        require(!releases(SPONSOR, ATTESTOR, refund(id, 2)), "it only pays");
        require(releases(SPONSOR, ATTESTOR, payment(id)), "before the submission deadline");
        require(token.balanceOf(winner) == 25 && status(id) == VectorCompetitionEscrow.Status.Paid && !releases(SPONSOR, ATTESTOR, payment(id)));
        (bytes32 competition,) = fund(terms(OBJECTIVE, true, true, false));
        require(!releases(SPONSOR, ATTESTOR, payment(competition)), "a competition keeps its schedule");
        (bytes32 unattested,) = fund(terms(JUDGMENT, true, false, true));
        require(!releases(SPONSOR, ATTESTOR, payment(unattested)) && !releases(SPONSOR, SPONSOR, payment(unattested)), "a sponsor alone cannot take the reward out");
    }

    function testReleaseRejectsSignaturesForDifferentPayments() public {
        (bytes32 id,) = fund(terms(JUDGMENT, true, true, true));
        VectorCompetitionEscrow.Resolution memory other = payment(id);
        other.recipient = vm.addr(77);
        (uint8 v, bytes32 r, bytes32 s) = sign(SPONSOR, Kind.Release, payment(id));
        (uint8 v2, bytes32 r2, bytes32 s2) = sign(ATTESTOR, Kind.Release, other);
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.release(other, v, r, s, v2, r2, s2);
    }

    // ── A stolen attestor key ────────────────────────────────────────────────────────────────────────────────────────

    function testRetiringTheAttestorStopsAForgedProposal() public {
        (bytes32 id, uint64 end) = open(OBJECTIVE, true, true);
        VectorCompetitionEscrow.Resolution memory forged = payment(id);
        forged.recipient = vm.addr(77);
        vm.warp(end);
        require(proposes(ATTESTOR, forged));
        require(!retires(OUTSIDER, id) && !retires(SPONSOR, id) && !retires(PRIMARY, id));
        vm.warp(end + 2 days - 1);
        require(retires(ATTESTOR, id));
        VectorCompetitionEscrow.Escrow memory record = escrow.getEscrow(id);
        require(record.attestorRetired && record.attestor == vm.addr(ATTESTOR), "a withdrawn attestor stays on record");
        require(escrow.refundOpensAt(id) == end + 5 days, "an early cancellation shortens nothing");
        require(record.readyAt == 0 && record.proposal == bytes32(0) && escrow.proposerOf(id) == address(0));
        vm.warp(end + 2 days);
        require(!executes(forged) && !proposes(ATTESTOR, forged) && !retires(ATTESTOR, id));
        VectorCompetitionEscrow.Resolution memory toAttestor = payment(id);
        toAttestor.recipient = vm.addr(ATTESTOR);
        require(!settles(PRIMARY, toAttestor), "nor can it be paid");
        require(settles(PRIMARY, payment(id)), "reviewers keep their turns");
    }

    /// A forged proposal at the last moment, cancelled at the last moment, must not leave reviewers without a turn.
    function testCancellingALateProposalLeavesReviewersTime() public {
        (bytes32 id, uint64 end) = open(OBJECTIVE, true, true);
        (bytes32 judged,) = fund(terms(JUDGMENT, true, true, false));
        VectorCompetitionEscrow.Resolution memory forged = payment(id);
        forged.recipient = vm.addr(77);
        vm.warp(end + 5 days - 1);
        require(proposes(ATTESTOR, forged) && proposes(ATTESTOR, payment(judged)));
        vm.warp(end + 7 days - 2);
        require(retires(ATTESTOR, id) && retires(ATTESTOR, judged));
        require(escrow.getEscrow(id).extendedTo == end + 9 days - 2 && escrow.refundOpensAt(id) == end + 9 days - 2);
        vm.warp(end + 9 days - 3);
        require(!refunds(id) && !refunds(judged));
        uint256 state = vm.snapshotState();
        require(settles(PRIMARY, payment(id)), "a reviewer can still settle");
        require(!settles(PRIMARY, payment(judged)) && settles(BACKUP, payment(judged)));
        vm.revertToState(state);
        require(proposes(SPONSOR, payment(judged)), "and in the judgment lane the sponsor can still pay");
        vm.warp(end + 9 days - 2);
        require(!settles(PRIMARY, payment(id)) && !proposes(ATTESTOR, payment(id)) && refunds(id) && !refunds(judged));
    }

    function testWithdrawingWithoutAProposalExtendsNothing() public {
        (bytes32 id, uint64 end) = open(OBJECTIVE, true, true);
        vm.warp(end + 1);
        require(retires(ATTESTOR, id) && escrow.getEscrow(id).extendedTo == 0 && escrow.refundOpensAt(id) == end + 5 days);
    }

    function testAReadyProposalCannotBeWithdrawn() public {
        (bytes32 id, uint64 end) = open(OBJECTIVE, false, true);
        vm.warp(end);
        require(proposes(ATTESTOR, payment(id)));
        vm.warp(end + 2 days);
        require(!retires(ATTESTOR, id) && executes(payment(id)) && !retires(ATTESTOR, id));
    }

    function testAfterRetirementTheSponsorCanProposeInTheJudgmentLaneOnly() public {
        (bytes32 judged, uint64 end) = fund(terms(JUDGMENT, true, true, true));
        (bytes32 objective,) = open(OBJECTIVE, false, true);
        require(retires(ATTESTOR, judged) && retires(ATTESTOR, objective), "before any proposal too");
        require(!releases(SPONSOR, ATTESTOR, payment(judged)));
        vm.warp(end);
        require(proposes(SPONSOR, payment(judged)) && !proposes(SPONSOR, payment(objective)));
        require(!retires(SPONSOR, judged), "nobody can take the sponsor's proposal back");
        vm.warp(end + 5 days);
        require(refunds(objective) && executes(payment(judged)));
    }

    // ── Absent authorities ───────────────────────────────────────────────────────────────────────────────────────────

    /// A malformed signature recovers to the zero address, which is also how an absent reviewer or attestor is stored.
    function testAMalformedSignatureIsNobody() public {
        (bytes32 unreviewed, uint64 end) = open(OBJECTIVE, false, true);
        (bytes32 unattested,) = fund(terms(OBJECTIVE, true, false, true));
        bytes4 invalid = VectorCompetitionEscrow.InvalidResolution.selector;
        VectorCompetitionEscrow.Resolution memory decision = payment(unattested);
        (uint8 v, bytes32 r, bytes32 s) = sign(SPONSOR, Kind.Release, decision);
        bytes32 one = bytes32(uint256(1));
        require(ecrecover(escrow.releaseDigest(decision), 27, bytes32(0), one) == address(0));
        vm.expectRevert(invalid);
        escrow.release(decision, v, r, s, 27, bytes32(0), one); // no attestor
        vm.expectRevert(invalid);
        escrow.retireAttestor(unattested, 27, bytes32(0), one);
        for (uint256 i = 0; i < 2; i++) { // before the challenge window ends nobody has a turn; afterwards only in the reviewed agreement
            vm.expectRevert(invalid);
            escrow.settle(payment(unreviewed), 27, bytes32(0), one);
            vm.expectRevert(invalid);
            escrow.settle(decision, 27, bytes32(0), one);
            vm.warp(end);
        }
        vm.expectRevert(invalid);
        escrow.propose(decision, 27, bytes32(0), one); // nobody proposes here
        require(!retires(ATTESTOR, unattested) && !retires(SPONSOR, unattested));
    }

    // ── Signatures ───────────────────────────────────────────────────────────────────────────────────────────────────

    function testASignatureWorksForOneKindOfAuthorizationOnly() public {
        (bytes32 id, uint64 end) = fund(terms(JUDGMENT, true, true, true));
        VectorCompetitionEscrow.Resolution memory decision = payment(id);
        vm.warp(end);
        for (uint256 kind = 0; kind < 3; kind++) {
            (uint8 v, bytes32 r, bytes32 s) = sign(ATTESTOR, Kind(kind), decision);
            (uint8 v2, bytes32 r2, bytes32 s2) = sign(SPONSOR, Kind(kind), decision);
            if (kind != uint256(Kind.Proposal)) { try escrow.propose(decision, v, r, s) { revert("not a proposal"); } catch {} }
            if (kind != uint256(Kind.Release)) { try escrow.release(decision, v2, r2, s2, v, r, s) { revert("not a release"); } catch {} }
            (v, r, s) = sign(PRIMARY, Kind(kind), decision);
            if (kind != uint256(Kind.Resolution)) { try escrow.settle(decision, v, r, s) { revert("not a resolution"); } catch {} }
        }
        require(status(id) == VectorCompetitionEscrow.Status.Funded && escrow.getEscrow(id).readyAt == 0);
    }

    function testSignaturesBindAgreementContractChainAndGeneration() public {
        (bytes32 id, uint64 end) = open(OBJECTIVE, true, true);
        (bytes32 other,) = open(OBJECTIVE, true, true);
        VectorCompetitionEscrow.Resolution memory decision = payment(id);
        (uint8 v, bytes32 r, bytes32 s) = sign(ATTESTOR, Kind.Proposal, decision);
        bytes32 here = escrow.proposalDigest(decision);
        VectorCompetitionEscrow twin = new VectorCompetitionEscrow(address(token));
        require(twin.proposalDigest(decision) != here && twin.retirementDigest(id) != escrow.retirementDigest(id));
        vm.chainId(84532);
        require(escrow.proposalDigest(decision) != here);
        vm.chainId(31337);
        vm.warp(end);
        VectorCompetitionEscrow.Resolution memory moved = payment(other);
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.propose(moved, v, r, s);
        uint256 n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141;
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.propose(decision, v == 27 ? 28 : 27, r, bytes32(n - uint256(s)));
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.propose(decision, v + 27, r, s);
        escrow.propose(decision, v, r, s);
    }

    function testAGeneration3SignatureIsNoAuthorization() public {
        (bytes32 id, uint64 end) = open(OBJECTIVE, true, true);
        VectorCompetitionEscrow.Resolution memory decision = payment(id);
        bytes32 domain = keccak256(abi.encode(keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("Vector Competition"), keccak256("3"), block.chainid, address(escrow)));
        bytes32 content = keccak256(abi.encode(keccak256("Resolution(bytes32 escrowId,bytes32 resolutionHash,bytes32 artifactHash,address recipient,uint8 outcome)"),
            decision.escrowId, decision.resolutionHash, decision.artifactHash, decision.recipient, decision.outcome));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(PRIMARY, keccak256(abi.encodePacked("\x19\x01", domain, content)));
        vm.warp(end);
        vm.expectRevert(VectorCompetitionEscrow.InvalidResolution.selector);
        escrow.settle(decision, v, r, s);
        require(settles(PRIMARY, decision));
    }

    function testUnknownAgreementsDoNothing() public {
        bytes32 unknown = keccak256("unknown");
        vm.warp(block.timestamp + 40 days);
        require(!settles(PRIMARY, payment(unknown)) && !proposes(ATTESTOR, payment(unknown)) && !executes(payment(unknown))
            && !releases(SPONSOR, ATTESTOR, payment(unknown)) && !retires(ATTESTOR, unknown) && !refunds(unknown));
        (address only, bool either) = escrow.authorityAt(unknown, uint64(block.timestamp));
        require(only == address(0) && !either && escrow.proposerOf(unknown) == address(0));
    }
}

/// Drives generation 4 agreements of every shape through every call, in any order, with every signer.
contract CompetitionEscrowV4Handler is EscrowV4Base {
    bytes32[] public ids;
    uint256 public terminalCalls;
    uint256 public paid;
    string public violation;

    constructor() { prepare(new CompetitionTestToken()); }

    function count() external view returns (uint256) { return ids.length; }
    function parts() external view returns (VectorCompetitionEscrow, CompetitionTestToken, address, address) { return (escrow, token, winner, sponsor); }

    function fail(string memory why) private { if (bytes(violation).length == 0) violation = why; }

    function create(uint64 reward, uint8 shape) external {
        if (ids.length >= 12) return;
        bool objective = shape % 2 == 0;
        VectorCompetitionEscrow.Terms memory agreed = terms(objective ? OBJECTIVE : JUDGMENT, !objective || (shape / 2) % 2 == 0, (shape / 4) % 2 == 0, (shape / 8) % 2 == 0);
        if (agreed.primary == address(0)) agreed.attestor = vm.addr(ATTESTOR);
        agreed.reward = 1 + reward % 50_000;
        (bytes32 id,) = fund(agreed);
        ids.push(id);
    }

    function advance(uint32 seconds_) external { vm.warp(block.timestamp + seconds_ % 40 hours); }

    function act(uint256 index, uint8 action, uint8 signer, uint8 outcome) external {
        if (ids.length == 0) return;
        bytes32 id = ids[index % ids.length];
        uint256 key = [PRIMARY, BACKUP, ATTESTOR, SPONSOR, OUTSIDER][signer % 5];
        outcome = 1 + outcome % 3;
        VectorCompetitionEscrow.Resolution memory decision = outcome == 1 ? payment(id) : refund(id, outcome);
        VectorCompetitionEscrow.Escrow memory before = escrow.getEscrow(id);
        (address only, bool either) = escrow.authorityAt(id, uint64(block.timestamp));
        address proposer = escrow.proposerOf(id);
        bool done;
        action = action % 6;
        if (action == 0) {
            done = settles(key, decision);
            if (done && !(either ? key == PRIMARY || key == BACKUP : vm.addr(key) == only)) fail("settled without authority");
        } else if (action == 1) {
            if (proposes(key, decision)) {
                if (vm.addr(key) != proposer || before.readyAt != 0 || block.timestamp < before.challengeEnd) fail("proposed without authority");
            }
        } else if (action == 2) {
            done = executes(decision);
            if (done && (before.readyAt == 0 || block.timestamp < before.readyAt)) fail("executed too early");
        } else if (action == 3) {
            done = releases(key, index % 4 == 0 ? key : ATTESTOR, decision);
            if (done && (key != SPONSOR || !before.exclusive || before.attestor == address(0) || before.attestorRetired)) fail("released without both signatures");
        } else if (action == 4) {
            if (retires(key, id) && (key != ATTESTOR || before.attestorRetired || (before.readyAt != 0 && block.timestamp >= before.readyAt))) fail("retired wrongly");
        } else {
            done = refunds(id);
            if (done && block.timestamp < (before.readyAt != 0 ? before.readyAt + 30 days
                : before.extendedTo > before.challengeEnd + 5 days ? before.extendedTo : before.challengeEnd + 5 days)) fail("refunded too early");
        }
        if (done) {
            terminalCalls++;
            if (before.status != VectorCompetitionEscrow.Status.Funded) fail("a second end");
            if (action != 5 && outcome == 1) paid += before.reward;
        }
    }
}

contract CompetitionEscrowV4Invariants is EscrowV4Base {
    CompetitionEscrowV4Handler private handler;

    function setUp() public {
        handler = new CompetitionEscrowV4Handler();
        (escrow, token, winner, sponsor) = handler.parts();
    }

    function targetContracts() public view returns (address[] memory targets) {
        targets = new address[](1);
        targets[0] = address(handler);
    }

    /// The contract holds exactly the open rewards; every other reward went once to the winner or back to the sponsor.
    function invariantConservationAndOneEnd() public view {
        require(bytes(handler.violation()).length == 0, handler.violation());
        uint256 held;
        uint256 ended;
        uint256 paid;
        for (uint256 i = 0; i < handler.count(); i++) {
            VectorCompetitionEscrow.Escrow memory record = escrow.getEscrow(handler.ids(i));
            if (record.status == VectorCompetitionEscrow.Status.Funded) held += record.reward; else ended++;
            if (record.status == VectorCompetitionEscrow.Status.Paid) paid += record.reward;
        }
        require(token.balanceOf(address(escrow)) == held && ended == handler.terminalCalls());
        require(token.balanceOf(winner) == paid && paid == handler.paid());
        require(token.balanceOf(sponsor) == 1_000_000 - held - paid);
    }

    /// Whatever happened before, every open agreement reaches an end that anyone can trigger.
    function invariantNothingIsLockedForEver() public {
        uint256 now_ = block.timestamp;
        vm.warp(now_ + 200 days);
        for (uint256 i = 0; i < handler.count(); i++) {
            bytes32 id = handler.ids(i);
            if (status(id) == VectorCompetitionEscrow.Status.Funded) require(refunds(id), "locked");
        }
        require(token.balanceOf(address(escrow)) == 0);
        vm.warp(now_);
    }
}
