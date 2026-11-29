// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {VectorPolicyEscrow, IPolicyToken} from "../src/VectorPolicyEscrow.sol";

interface PolicyVm {
    function prank(address) external;
    function expectRevert(bytes4) external;
    function warp(uint256) external;
    function addr(uint256) external returns (address);
    function sign(uint256, bytes32) external returns (uint8, bytes32, bytes32);
    function chainId(uint256) external;
}

contract PolicyToken is IPolicyToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    bool public rejectTransfers;
    function mint(address to, uint256 amount) external { balanceOf[to] += amount; }
    function setRejectTransfers(bool reject) external { rejectTransfers = reject; }
    function approve(address spender, uint256 amount) external returns (bool) { allowance[msg.sender][spender] = amount; return true; }
    function transfer(address to, uint256 amount) external returns (bool) {
        if (rejectTransfers) return false;
        balanceOf[msg.sender] -= amount; balanceOf[to] += amount; return true;
    }
    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        allowance[from][msg.sender] -= amount; balanceOf[from] -= amount; balanceOf[to] += amount; return true;
    }
}

contract VectorPolicyEscrowTest {
    PolicyVm private constant vm = PolicyVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    VectorPolicyEscrow private escrow;
    PolicyToken private token;
    address private sponsor;
    address private agent;
    address private verifier;
    address private primary;
    address private backup;
    bytes32 private constant TASK = keccak256("task");
    bytes32 private constant MANIFEST = keccak256("manifest");
    bytes32 private constant POLICY = keccak256("policy");
    bytes32 private constant CRITERION = keccak256("criterion:tests-pass");
    bytes32 private constant SUBMISSION = keccak256("submission");
    bytes32 private constant EVIDENCE = keccak256("evidence");
    bytes32 private constant REASON = keccak256("reason");

    function setUp() public {
        vm.warp(1000);
        escrow = new VectorPolicyEscrow(); token = new PolicyToken();
        sponsor = vm.addr(10); agent = vm.addr(20); verifier = vm.addr(30); primary = vm.addr(40); backup = vm.addr(50);
        token.mint(sponsor, 10000);
        vm.prank(sponsor); token.approve(address(escrow), type(uint256).max);
    }
    function _terms() private view returns (VectorPolicyEscrow.Terms memory t) {
        t = VectorPolicyEscrow.Terms({taskHash:TASK,manifestHash:MANIFEST,policyHash:POLICY,criteriaRoot:CRITERION,
            token:address(token),agent:agent,reward:100,primaryFee:7,backupFee:11,verifier:verifier,primaryReviewer:primary,backupReviewer:backup,
            submissionDeadline:2000,verificationDeadline:2100,proposalDeadline:2200,challengeDeadline:2300,primaryDeadline:2400,backupDeadline:2500});
    }
    function _fund() private returns (uint256 id) { VectorPolicyEscrow.Terms memory t=_terms(); t.taskHash=keccak256(abi.encode(TASK,escrow.nextEscrowId())); vm.prank(sponsor); id = escrow.createEscrow(t); }
    function _submit() private returns (uint256 id) {
        id = _fund(); vm.prank(agent); escrow.reserve(id); vm.prank(agent); escrow.submit(id,SUBMISSION,EVIDENCE);
    }
    function _sign(uint256 key, bytes32 digest) private returns (bytes memory) {
        (uint8 v,bytes32 r,bytes32 s)=vm.sign(key,digest); return abi.encodePacked(r,s,v);
    }
    function _verification(uint256 id,uint8 result) private view returns (VectorPolicyEscrow.Verification memory) {
        return VectorPolicyEscrow.Verification(id,escrow.getEscrow(id).terms.taskHash,MANIFEST,POLICY,SUBMISSION,EVIDENCE,result,id,2100);
    }
    function _attest(uint256 id,uint8 result) private {
        VectorPolicyEscrow.Verification memory v=_verification(id,result);
        escrow.attestVerification(v,_sign(30,escrow.verificationDigest(v)));
    }
    function _propose(uint256 id,bool release) private {
        vm.prank(sponsor); escrow.propose(id,release,release?bytes32(0):CRITERION,REASON,new bytes32[](0));
    }
    function _decision(uint256 id,uint8 stage,uint8 outcome) private view returns (VectorPolicyEscrow.Decision memory) {
        return VectorPolicyEscrow.Decision(id,escrow.getEscrow(id).terms.taskHash,MANIFEST,POLICY,SUBMISSION,EVIDENCE,outcome,
            outcome==1?agent:outcome==2?sponsor:address(0),address(token),100,stage==1?primary:backup,stage,id,2500,REASON);
    }
    function _review(uint256 id,uint8 stage,uint8 outcome) private {
        VectorPolicyEscrow.Decision memory d=_decision(id,stage,outcome);
        escrow.adjudicate(d,_sign(stage==1?40:50,escrow.decisionDigest(d)));
    }
    function _eq(uint256 a,uint256 b) private pure { require(a==b,"not equal"); }
    function _conserved(uint256 live) private view {
        _eq(token.balanceOf(address(escrow)),live);
        _eq(token.balanceOf(sponsor)+token.balanceOf(agent)+token.balanceOf(primary)+token.balanceOf(backup)+live,10000);
    }
    function _status(uint256 id,VectorPolicyEscrow.Status expected) private view { require(escrow.getEscrow(id).status==expected,"wrong status"); }

    function testSponsorCannotFundTheSameTaskTwice() public {
        uint256 id=_fund(); VectorPolicyEscrow.Terms memory t=escrow.getEscrow(id).terms;
        _eq(escrow.taskEscrows(sponsor,t.taskHash),id);
        vm.expectRevert(VectorPolicyEscrow.InvalidState.selector); vm.prank(sponsor); escrow.createEscrow(t);
        _conserved(118);
    }
    function testFundingAndReservationBindImmutableTerms() public {
        uint256 id=_fund(); _conserved(118);
        vm.prank(agent); escrow.reserve(id);
        VectorPolicyEscrow.Escrow memory e=escrow.getEscrow(id);
        require(e.terms.manifestHash==MANIFEST && e.terms.agent==agent && e.agent==agent,"terms");
        vm.prank(agent); escrow.releaseReservation(id);
        vm.prank(agent); escrow.reserve(id);
        vm.prank(agent); escrow.submit(id,SUBMISSION,EVIDENCE);
        vm.expectRevert(VectorPolicyEscrow.InvalidState.selector); vm.prank(agent); escrow.releaseReservation(id);
        vm.expectRevert(VectorPolicyEscrow.InvalidState.selector); vm.prank(agent); escrow.submit(id,SUBMISSION,EVIDENCE);
    }
    function testCannotReserveAsAnotherAgentOrSubmitAsSponsor() public {
        uint256 id=_fund();
        vm.expectRevert(VectorPolicyEscrow.Unauthorized.selector); vm.prank(sponsor); escrow.reserve(id);
        vm.prank(agent); escrow.reserve(id);
        vm.expectRevert(VectorPolicyEscrow.Unauthorized.selector); vm.prank(sponsor); escrow.submit(id,SUBMISSION,EVIDENCE);
    }
    function testInvalidTermsAndConflictingIdentitiesRejected() public {
        VectorPolicyEscrow.Terms memory t=_terms(); t.agent=sponsor;
        vm.expectRevert(VectorPolicyEscrow.InvalidTerms.selector); vm.prank(sponsor); escrow.createEscrow(t);
        t=_terms(); t.verifier=sponsor;
        vm.expectRevert(VectorPolicyEscrow.InvalidTerms.selector); vm.prank(sponsor); escrow.createEscrow(t);
        t=_terms(); t.backupReviewer=primary;
        vm.expectRevert(VectorPolicyEscrow.InvalidTerms.selector); vm.prank(sponsor); escrow.createEscrow(t);
        t=_terms(); t.primaryDeadline=t.challengeDeadline;
        vm.expectRevert(VectorPolicyEscrow.InvalidTerms.selector); vm.prank(sponsor); escrow.createEscrow(t);
    }
    function testUnchallengedAcceptanceOnlyAfterClosure() public {
        uint256 id=_submit(); _attest(id,1); _propose(id,true);
        vm.warp(2299); vm.expectRevert(VectorPolicyEscrow.InvalidTime.selector); escrow.finalizeProposal(id);
        vm.warp(2300); escrow.finalizeProposal(id);
        _status(id,VectorPolicyEscrow.Status.Released); _eq(token.balanceOf(agent),100); _eq(token.balanceOf(sponsor),9900); _conserved(0);
        vm.expectRevert(VectorPolicyEscrow.InvalidState.selector); escrow.finalizeProposal(id);
        vm.warp(2500); vm.expectRevert(VectorPolicyEscrow.InvalidState.selector); escrow.timeout(id);
    }
    function testRejectionRequiresFrozenCriterionAndRefunds() public {
        uint256 id=_submit(); _attest(id,2);
        vm.expectRevert(VectorPolicyEscrow.InvalidContext.selector); vm.prank(sponsor); escrow.propose(id,false,keccak256("changed"),REASON,new bytes32[](0));
        _propose(id,false); vm.warp(2300); escrow.finalizeProposal(id); _status(id,VectorPolicyEscrow.Status.Refunded); _conserved(0); _eq(token.balanceOf(sponsor),10000);
    }
    function testSponsorCannotFabricatePassOrAcceptFailedChecks() public {
        uint256 id=_submit();
        vm.expectRevert(VectorPolicyEscrow.InvalidContext.selector); vm.prank(sponsor); escrow.propose(id,true,0,REASON,new bytes32[](0));
        VectorPolicyEscrow.Verification memory v=_verification(id,1); bytes memory sig=_sign(10,escrow.verificationDigest(v));
        vm.expectRevert(VectorPolicyEscrow.InvalidSignature.selector); escrow.attestVerification(v,sig);
        _attest(id,2);
        vm.expectRevert(VectorPolicyEscrow.InvalidContext.selector); vm.prank(sponsor); escrow.propose(id,true,0,REASON,new bytes32[](0));
    }
    function testProposalsAreImmutableAndVerificationCannotBeReplaced() public {
        uint256 id=_submit(); _attest(id,1); _propose(id,true);
        vm.expectRevert(VectorPolicyEscrow.InvalidState.selector); vm.prank(sponsor); escrow.propose(id,false,CRITERION,REASON,new bytes32[](0));
        VectorPolicyEscrow.Verification memory v=_verification(id,2); bytes memory sig=_sign(30,escrow.verificationDigest(v));
        vm.expectRevert(VectorPolicyEscrow.InvalidState.selector); escrow.attestVerification(v,sig);
    }
    function testChallengeEitherPartyAggregatesOneRoundAndRequiresReview() public {
        uint256 id=_submit(); _attest(id,1); _propose(id,true);
        vm.prank(agent); escrow.challenge(id,REASON); vm.prank(sponsor); escrow.challenge(id,REASON);
        vm.expectRevert(VectorPolicyEscrow.InvalidState.selector); vm.prank(agent); escrow.challenge(id,REASON);
        vm.warp(2300); vm.expectRevert(VectorPolicyEscrow.InvalidState.selector); escrow.finalizeProposal(id);
        _review(id,1,2); _eq(token.balanceOf(primary),7); _eq(token.balanceOf(backup),0); _eq(token.balanceOf(sponsor),9993); _conserved(0);
    }
    function testLateChallengeRejectedAtExactClosure() public {
        uint256 id=_submit(); _attest(id,1); _propose(id,true); vm.warp(2300);
        vm.expectRevert(VectorPolicyEscrow.InvalidTime.selector); vm.prank(agent); escrow.challenge(id,REASON);
        escrow.finalizeProposal(id); _conserved(0);
    }
    function testReviewerCannotOverrideUnchallengedValidProposal() public {
        uint256 id=_submit(); _attest(id,1); _propose(id,true); vm.warp(2300);
        VectorPolicyEscrow.Decision memory d=_decision(id,1,2); bytes memory sig=_sign(40,escrow.decisionDigest(d));
        vm.expectRevert(VectorPolicyEscrow.InvalidState.selector); escrow.adjudicate(d,sig);
    }
    function testInconclusiveAutomaticallyEscalatesAndPrimaryMayResolve() public {
        uint256 id=_submit(); _attest(id,3);
        vm.expectRevert(VectorPolicyEscrow.InvalidContext.selector); vm.prank(sponsor); escrow.propose(id,true,0,REASON,new bytes32[](0));
        vm.warp(2300); _review(id,1,1); _eq(token.balanceOf(agent),100); _eq(token.balanceOf(primary),7); _eq(token.balanceOf(sponsor),9893); _conserved(0);
    }
    function testSponsorSilenceAndMissingVerificationRequireReview() public {
        uint256 id=_submit(); vm.warp(2300);
        vm.expectRevert(VectorPolicyEscrow.InvalidState.selector); escrow.finalizeProposal(id);
        _review(id,1,1); _conserved(0);
    }
    function testPrimaryCannotActBeforeClosureAndBackupCannotActEarly() public {
        uint256 id=_submit(); VectorPolicyEscrow.Decision memory d=_decision(id,1,1); bytes memory sig=_sign(40,escrow.decisionDigest(d));
        vm.warp(2299); vm.expectRevert(VectorPolicyEscrow.InvalidTime.selector); escrow.adjudicate(d,sig);
        d=_decision(id,2,1); sig=_sign(50,escrow.decisionDigest(d));
        vm.warp(2399); vm.expectRevert(VectorPolicyEscrow.Unauthorized.selector); escrow.adjudicate(d,sig);
    }
    function testPrimaryExpiresExactlyWhenBackupOpens() public {
        uint256 id=_submit(); VectorPolicyEscrow.Decision memory d=_decision(id,1,1); bytes memory sig=_sign(40,escrow.decisionDigest(d));
        vm.warp(2400); vm.expectRevert(VectorPolicyEscrow.Unauthorized.selector); escrow.adjudicate(d,sig);
        _review(id,2,2); _eq(token.balanceOf(backup),11); _eq(token.balanceOf(primary),0); _eq(token.balanceOf(sponsor),9989); _conserved(0);
    }
    function testUnresolvedPrimaryThenBackupPaysBothFixedFees() public {
        uint256 id=_submit(); vm.warp(2300); _review(id,1,3); _status(id,VectorPolicyEscrow.Status.Submitted); _conserved(118);
        VectorPolicyEscrow.Decision memory d=_decision(id,1,1); d.nonce=99; bytes memory sig=_sign(40,escrow.decisionDigest(d));
        vm.expectRevert(VectorPolicyEscrow.InvalidState.selector); escrow.adjudicate(d,sig);
        vm.warp(2400); _review(id,2,1); _eq(token.balanceOf(primary),7); _eq(token.balanceOf(backup),11); _eq(token.balanceOf(agent),100); _conserved(0);
    }
    function testBothUnresolvedThenTerminalRefundKeepsEarnedFees() public {
        uint256 id=_submit(); vm.warp(2300); _review(id,1,3); vm.warp(2400); _review(id,2,3);
        vm.warp(2499); vm.expectRevert(VectorPolicyEscrow.InvalidTime.selector); escrow.timeout(id);
        vm.warp(2500); escrow.timeout(id); _status(id,VectorPolicyEscrow.Status.UnresolvedTimeout); _eq(token.balanceOf(sponsor),9982); _eq(token.balanceOf(primary),7); _eq(token.balanceOf(backup),11); _conserved(0);
    }
    function testTotalReviewerOutageRefundsAllAsUnresolved() public {
        uint256 id=_submit(); vm.warp(2500); escrow.timeout(id); _status(id,VectorPolicyEscrow.Status.UnresolvedTimeout); _eq(token.balanceOf(sponsor),10000); _conserved(0);
    }
    function testEligibleButUnrelayedProposalTimesOutAtFinalDeadline() public {
        uint256 id=_submit(); _attest(id,1); _propose(id,true); vm.warp(2500);
        vm.expectRevert(VectorPolicyEscrow.InvalidTime.selector); escrow.finalizeProposal(id);
        escrow.timeout(id); _status(id,VectorPolicyEscrow.Status.UnresolvedTimeout); _eq(token.balanceOf(agent),0); _conserved(0);
    }
    function testNoSubmissionRefundAndExactSubmissionBoundary() public {
        uint256 id=_fund(); vm.prank(agent); escrow.reserve(id);
        vm.warp(1999); vm.expectRevert(VectorPolicyEscrow.InvalidTime.selector); escrow.refundNoSubmission(id);
        vm.warp(2000); vm.expectRevert(VectorPolicyEscrow.InvalidTime.selector); vm.prank(agent); escrow.submit(id,SUBMISSION,EVIDENCE);
        escrow.refundNoSubmission(id); _eq(token.balanceOf(sponsor),10000); _conserved(0);
    }
    function testVerificationAndProposalExactDeadlineBoundaries() public {
        uint256 id=_submit(); VectorPolicyEscrow.Verification memory v=_verification(id,1); v.expiry=2200;
        bytes memory sig=_sign(30,escrow.verificationDigest(v)); vm.warp(2100);
        vm.expectRevert(VectorPolicyEscrow.InvalidTime.selector); escrow.attestVerification(v,sig);
        vm.warp(1000); _attest(id,1); vm.warp(2200);
        vm.expectRevert(VectorPolicyEscrow.InvalidTime.selector); vm.prank(sponsor); escrow.propose(id,true,0,REASON,new bytes32[](0));
    }
    function testExpiredAndWrongSignerDecisionRejected() public {
        uint256 id=_submit(); vm.warp(2300); VectorPolicyEscrow.Decision memory d=_decision(id,1,1); d.expiry=2300;
        bytes memory sig=_sign(40,escrow.decisionDigest(d)); vm.expectRevert(VectorPolicyEscrow.InvalidTime.selector); escrow.adjudicate(d,sig);
        d.expiry=2500; sig=_sign(10,escrow.decisionDigest(d)); vm.expectRevert(VectorPolicyEscrow.InvalidSignature.selector); escrow.adjudicate(d,sig);
    }
    function testDecisionCrossTaskCrossChainAndCrossContractRejected() public {
        uint256 first=_submit(); uint256 second=_submit(); vm.warp(2300);
        VectorPolicyEscrow.Decision memory d=_decision(first,1,1); bytes memory sig=_sign(40,escrow.decisionDigest(d));
        d.escrowId=second; d.taskHash=escrow.getEscrow(second).terms.taskHash; vm.expectRevert(VectorPolicyEscrow.InvalidSignature.selector); escrow.adjudicate(d,sig);
        d.escrowId=first; d.taskHash=escrow.getEscrow(first).terms.taskHash; uint256 originalChain=block.chainid; vm.chainId(originalChain+1);
        vm.expectRevert(VectorPolicyEscrow.InvalidSignature.selector); escrow.adjudicate(d,sig); vm.chainId(originalChain);
        VectorPolicyEscrow other=new VectorPolicyEscrow(); sig=_sign(40,other.decisionDigest(d));
        vm.expectRevert(VectorPolicyEscrow.InvalidSignature.selector); escrow.adjudicate(d,sig);
    }
    function testAlteredDecisionContextRejected() public {
        uint256 id=_submit(); vm.warp(2300);
        for(uint8 field;field<9;field++) {
            VectorPolicyEscrow.Decision memory d=_decision(id,1,1);
            if(field==0)d.taskHash=bytes32(uint256(1));
            else if(field==1)d.manifestHash=bytes32(uint256(1));
            else if(field==2)d.policyHash=bytes32(uint256(1));
            else if(field==3)d.submissionHash=bytes32(uint256(1));
            else if(field==4)d.evidenceRoot=bytes32(uint256(1));
            else if(field==5)d.token=address(1);
            else if(field==6)d.amount=99;
            else if(field==7)d.recipient=sponsor;
            else d.reasonHash=0;
            bytes memory sig=_sign(40,escrow.decisionDigest(d));
            vm.expectRevert(VectorPolicyEscrow.InvalidContext.selector); escrow.adjudicate(d,sig);
        }
    }
    function testNonceCannotBeReusedAcrossTasks() public {
        uint256 first=_submit(); uint256 second=_submit(); vm.warp(2300); _review(first,1,1);
        VectorPolicyEscrow.Decision memory d=_decision(second,1,1); d.nonce=first; bytes memory sig=_sign(40,escrow.decisionDigest(d));
        vm.expectRevert(VectorPolicyEscrow.NonceUsed.selector); escrow.adjudicate(d,sig);
        _review(second,1,1); _conserved(0);
    }
    function testTransferFailureRollsBackStatusAndNonceAtomically() public {
        uint256 id=_submit(); vm.warp(2300); token.setRejectTransfers(true);
        VectorPolicyEscrow.Decision memory d=_decision(id,1,1); bytes memory sig=_sign(40,escrow.decisionDigest(d));
        vm.expectRevert(VectorPolicyEscrow.TransferFailed.selector); escrow.adjudicate(d,sig);
        _status(id,VectorPolicyEscrow.Status.Submitted); require(!escrow.usedNonces(primary,id),"nonce consumed on failed transfer"); _conserved(118);
        token.setRejectTransfers(false); escrow.adjudicate(d,sig); _conserved(0);
    }
    function testFuzzEveryTerminalPathConservesFunds(uint8 rawPath) public {
        uint8 path=rawPath%8; uint256 id;
        if(path==0) { id=_fund(); vm.warp(2000); escrow.refundNoSubmission(id); }
        else {
            id=_submit();
            if(path==1||path==2) { _attest(id,path==1?1:2); _propose(id,path==1); vm.warp(2300); escrow.finalizeProposal(id); }
            else if(path==3||path==4) { vm.warp(2300); _review(id,1,path==3?1:2); }
            else if(path==5) { vm.warp(2400); _review(id,2,1); }
            else if(path==6) { vm.warp(2300); _review(id,1,3); vm.warp(2400); _review(id,2,2); }
            else { vm.warp(2500); escrow.timeout(id); }
        }
        _conserved(0); require(uint8(escrow.getEscrow(id).status)>=3,"not terminal");
    }
}

/// @dev The invariant exercises actual deposits, submissions and terminal transfers on every handler call.
/// A seeded live escrow ensures an empty mapping cannot satisfy conservation vacuously.
contract PolicyConservationHandler {
    PolicyVm private constant vm = PolicyVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    VectorPolicyEscrow public escrow;
    PolicyToken public token;
    address public agent;
    address public primary;
    address public backup;
    uint256 public deposited;
    uint256 public completed;
    uint256 public liveId;
    bytes32 private constant HASH = keccak256("committed");

    constructor(VectorPolicyEscrow target,PolicyToken asset) {
        escrow=target; token=asset; agent=vm.addr(20); primary=vm.addr(40); backup=vm.addr(50);
        token.approve(address(target),type(uint256).max);
        liveId=_create();
    }
    function _create() private returns(uint256 id) {
        token.mint(address(this),118); deposited+=118;
        uint64 t=uint64(block.timestamp)+1000;
        VectorPolicyEscrow.Terms memory terms=VectorPolicyEscrow.Terms({taskHash:bytes32(escrow.nextEscrowId()),manifestHash:HASH,policyHash:HASH,criteriaRoot:HASH,
            token:address(token),agent:agent,reward:100,primaryFee:7,backupFee:11,verifier:vm.addr(30),primaryReviewer:primary,backupReviewer:backup,
            submissionDeadline:t,verificationDeadline:t+100,proposalDeadline:t+200,challengeDeadline:t+300,primaryDeadline:t+400,backupDeadline:t+500});
        id=escrow.createEscrow(terms);
    }
    function _sign(uint256 key,bytes32 digest) private returns(bytes memory) {
        (uint8 v,bytes32 r,bytes32 s)=vm.sign(key,digest); return abi.encodePacked(r,s,v);
    }
    function _review(uint256 id,uint8 stage,uint8 outcome) private {
        VectorPolicyEscrow.Escrow memory e=escrow.getEscrow(id);
        VectorPolicyEscrow.Decision memory d=VectorPolicyEscrow.Decision(id,e.terms.taskHash,HASH,HASH,HASH,HASH,outcome,
            outcome==1?agent:outcome==2?address(this):address(0),address(token),100,stage==1?primary:backup,stage,id,e.terms.backupDeadline,HASH);
        escrow.adjudicate(d,_sign(stage==1?40:50,escrow.decisionDigest(d)));
    }
    function exercise(uint8 rawPath) external {
        uint256 id=liveId; uint8 path=rawPath%8;
        VectorPolicyEscrow.Escrow memory e=escrow.getEscrow(id);
        if(path==0) { vm.warp(e.terms.submissionDeadline); escrow.refundNoSubmission(id); }
        else {
            vm.prank(agent); escrow.reserve(id); vm.prank(agent); escrow.submit(id,HASH,HASH);
            if(path==1||path==2) {
                VectorPolicyEscrow.Verification memory v=VectorPolicyEscrow.Verification(id,e.terms.taskHash,HASH,HASH,HASH,HASH,path==1?1:2,id,e.terms.verificationDeadline);
                escrow.attestVerification(v,_sign(30,escrow.verificationDigest(v)));
                escrow.propose(id,path==1,HASH,HASH,new bytes32[](0));
                vm.warp(e.terms.challengeDeadline); escrow.finalizeProposal(id);
            } else if(path==3||path==4) { vm.warp(e.terms.challengeDeadline); _review(id,1,path==3?1:2); }
            else if(path==5) { vm.warp(e.terms.primaryDeadline); _review(id,2,1); }
            else if(path==6) { vm.warp(e.terms.challengeDeadline); _review(id,1,3); vm.warp(e.terms.primaryDeadline); _review(id,2,2); }
            else { vm.warp(e.terms.backupDeadline); escrow.timeout(id); }
        }
        completed++;
        liveId=_create();
    }
}

contract VectorPolicyConservationInvariant {
    VectorPolicyEscrow private escrow;
    PolicyToken private token;
    PolicyConservationHandler private handler;
    address[] private targets;
    function setUp() public {
        escrow=new VectorPolicyEscrow(); token=new PolicyToken(); handler=new PolicyConservationHandler(escrow,token);
        handler.exercise(1); // Prove that a nonzero solver payment has already happened before fuzzing starts.
        handler.exercise(6); // Also seed both reviewer payments.
        targets.push(address(handler));
    }
    function targetContracts() public view returns(address[] memory) { return targets; }
    function invariantFundsConservedAcrossPopulatedEscrows() public view {
        uint256 locked;
        for(uint256 id=1;id<escrow.nextEscrowId();id++) {
            VectorPolicyEscrow.Escrow memory e=escrow.getEscrow(id);
            if(uint8(e.status)<3) locked+=uint256(e.terms.reward)+e.terms.primaryFee+e.terms.backupFee;
        }
        require(handler.completed()>=2 && token.balanceOf(handler.agent())>=100,"vacuous exercise");
        require(token.balanceOf(address(escrow))==locked && locked==118,"escrow accounting");
        require(token.balanceOf(address(escrow))+token.balanceOf(address(handler))+token.balanceOf(handler.agent())+token.balanceOf(handler.primary())+token.balanceOf(handler.backup())==handler.deposited(),"supply accounting");
    }
}
