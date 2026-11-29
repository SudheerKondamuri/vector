// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface IPolicyToken {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @notice Bounded, precommitted software-task escrow. Signatures authorize judgments; they do not prove code correct.
/// @dev Supports standard, non-rebasing ERC20 tokens only. A verifier attestation is an explicit trust boundary.
contract VectorPolicyEscrow {
    enum Status { Funded, Reserved, Submitted, Released, Refunded, UnresolvedTimeout }
    enum Outcome { None, Release, Refund, Unresolved }
    enum Result { None, Pass, Fail, Inconclusive }
    struct Terms {
        bytes32 taskHash;
        bytes32 manifestHash;
        bytes32 policyHash;
        bytes32 criteriaRoot;
        address token;
        address agent;
        uint128 reward;
        uint128 primaryFee;
        uint128 backupFee;
        address verifier;
        address primaryReviewer;
        address backupReviewer;
        uint64 submissionDeadline;
        uint64 verificationDeadline;
        uint64 proposalDeadline;
        uint64 challengeDeadline;
        uint64 primaryDeadline;
        uint64 backupDeadline;
    }
    struct Escrow {
        Terms terms;
        address sponsor;
        address agent;
        bytes32 submissionHash;
        bytes32 evidenceRoot;
        bytes32 proposalReason;
        bytes32 proposalCriterion;
        Result verification;
        Outcome proposal;
        Status status;
        bool sponsorChallenged;
        bool agentChallenged;
        bool primaryReviewed;
        bool backupReviewed;
    }
    struct Verification {
        uint256 escrowId;
        bytes32 taskHash;
        bytes32 manifestHash;
        bytes32 policyHash;
        bytes32 submissionHash;
        bytes32 evidenceRoot;
        uint8 result;
        uint256 nonce;
        uint64 expiry;
    }
    struct Decision {
        uint256 escrowId;
        bytes32 taskHash;
        bytes32 manifestHash;
        bytes32 policyHash;
        bytes32 submissionHash;
        bytes32 evidenceRoot;
        uint8 outcome;
        address recipient;
        address token;
        uint256 amount;
        address authority;
        uint8 stage;
        uint256 nonce;
        uint64 expiry;
        bytes32 reasonHash;
    }

    bytes32 public constant VERIFICATION_TYPEHASH = keccak256("Verification(uint256 escrowId,bytes32 taskHash,bytes32 manifestHash,bytes32 policyHash,bytes32 submissionHash,bytes32 evidenceRoot,uint8 result,uint256 nonce,uint64 expiry)");
    bytes32 public constant DECISION_TYPEHASH = keccak256("Decision(uint256 escrowId,bytes32 taskHash,bytes32 manifestHash,bytes32 policyHash,bytes32 submissionHash,bytes32 evidenceRoot,uint8 outcome,address recipient,address token,uint256 amount,address authority,uint8 stage,uint256 nonce,uint64 expiry,bytes32 reasonHash)");
    bytes32 private constant DOMAIN_TYPEHASH = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    uint256 private constant HALF_ORDER = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    uint256 public nextEscrowId = 1;
    mapping(uint256 => Escrow) private records;
    mapping(address => mapping(bytes32 => uint256)) public taskEscrows;
    mapping(address => mapping(uint256 => bool)) public usedNonces;
    uint256 private entered;

    error InvalidTerms();
    error MissingEscrow();
    error Unauthorized();
    error InvalidState();
    error InvalidContext();
    error InvalidSignature();
    error InvalidTime();
    error NonceUsed();
    error TransferFailed();
    error Reentrancy();

    event EscrowFunded(uint256 indexed escrowId, address indexed sponsor, bytes32 indexed manifestHash, bytes32 policyHash, uint256 deposited);
    event Reserved(uint256 indexed escrowId, address indexed agent);
    event ReservationReleased(uint256 indexed escrowId, address indexed agent);
    event Submitted(uint256 indexed escrowId, bytes32 submissionHash, bytes32 evidenceRoot);
    event VerificationRecorded(uint256 indexed escrowId, uint8 result, bytes32 evidenceRoot);
    event ProposalRecorded(uint256 indexed escrowId, uint8 outcome, bytes32 criterionHash, bytes32 reasonHash);
    event Challenged(uint256 indexed escrowId, address indexed party, bytes32 reasonHash);
    event ReviewRecorded(uint256 indexed escrowId, address indexed authority, uint8 stage, uint8 outcome, bytes32 reasonHash);
    event Settled(uint256 indexed escrowId, uint8 status, address indexed recipient, uint256 reward, uint256 primaryFee, uint256 backupFee, uint256 sponsorFeeRefund);

    modifier lock() { if (entered != 0) revert Reentrancy(); entered = 1; _; entered = 0; }

    function DOMAIN_SEPARATOR() public view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN_TYPEHASH, keccak256("VectorPolicyEscrow"), keccak256("1"), block.chainid, address(this)));
    }
    function getEscrow(uint256 id) external view returns (Escrow memory) { return _escrow(id); }
    function verificationDigest(Verification calldata v) external view returns (bytes32) { return _digest(keccak256(abi.encode(VERIFICATION_TYPEHASH, v))); }
    function decisionDigest(Decision calldata d) external view returns (bytes32) { return _digest(keccak256(abi.encode(DECISION_TYPEHASH, d))); }

    function createEscrow(Terms calldata t) external lock returns (uint256 id) {
        if (t.token.code.length == 0 || t.verifier == address(0) || t.primaryReviewer == address(0) || t.backupReviewer == address(0)
            || t.verifier == msg.sender || t.primaryReviewer == msg.sender || t.backupReviewer == msg.sender
            || t.agent == address(0) || t.agent == msg.sender || t.agent == t.verifier || t.agent == t.primaryReviewer || t.agent == t.backupReviewer
            || t.primaryReviewer == t.backupReviewer || t.reward == 0 || t.taskHash == 0 || t.manifestHash == 0 || t.policyHash == 0 || t.criteriaRoot == 0) revert InvalidTerms();
        if (!(block.timestamp < t.submissionDeadline && t.submissionDeadline < t.verificationDeadline && t.verificationDeadline < t.proposalDeadline
            && t.proposalDeadline < t.challengeDeadline && t.challengeDeadline < t.primaryDeadline && t.primaryDeadline < t.backupDeadline)) revert InvalidTerms();
        if (taskEscrows[msg.sender][t.taskHash] != 0) revert InvalidState();
        id = nextEscrowId++;
        taskEscrows[msg.sender][t.taskHash] = id;
        Escrow storage e = records[id];
        e.terms = t;
        e.sponsor = msg.sender;
        uint256 total = uint256(t.reward) + t.primaryFee + t.backupFee;
        uint256 beforeBalance = IPolicyToken(t.token).balanceOf(address(this));
        _callToken(t.token, abi.encodeCall(IPolicyToken.transferFrom, (msg.sender, address(this), total)));
        if (IPolicyToken(t.token).balanceOf(address(this)) != beforeBalance + total) revert TransferFailed();
        emit EscrowFunded(id, msg.sender, t.manifestHash, t.policyHash, total);
    }

    function reserve(uint256 id) external lock {
        Escrow storage e = _escrow(id);
        if (e.status != Status.Funded) revert InvalidState();
        if (block.timestamp >= e.terms.submissionDeadline) revert InvalidTime();
        if (msg.sender != e.terms.agent) revert Unauthorized();
        e.agent = msg.sender;
        e.status = Status.Reserved;
        emit Reserved(id, msg.sender);
    }
    function releaseReservation(uint256 id) external lock {
        Escrow storage e = _escrow(id);
        if (e.status != Status.Reserved) revert InvalidState();
        if (msg.sender != e.agent) revert Unauthorized();
        if (block.timestamp >= e.terms.submissionDeadline) revert InvalidTime();
        address agent = e.agent;
        e.agent = address(0);
        e.status = Status.Funded;
        emit ReservationReleased(id, agent);
    }
    function submit(uint256 id, bytes32 submissionHash, bytes32 evidenceRoot) external lock {
        Escrow storage e = _escrow(id);
        if (e.status != Status.Reserved) revert InvalidState();
        if (msg.sender != e.agent) revert Unauthorized();
        if (block.timestamp >= e.terms.submissionDeadline) revert InvalidTime();
        if (submissionHash == 0 || evidenceRoot == 0) revert InvalidContext();
        e.submissionHash = submissionHash;
        e.evidenceRoot = evidenceRoot;
        e.status = Status.Submitted;
        emit Submitted(id, submissionHash, evidenceRoot);
    }
    function attestVerification(Verification calldata v, bytes calldata signature) external lock {
        Escrow storage e = _escrow(v.escrowId);
        if (e.status != Status.Submitted || e.verification != Result.None) revert InvalidState();
        if (block.timestamp >= e.terms.verificationDeadline) revert InvalidTime();
        if (v.taskHash != e.terms.taskHash || v.manifestHash != e.terms.manifestHash || v.policyHash != e.terms.policyHash
            || v.submissionHash != e.submissionHash || v.evidenceRoot != e.evidenceRoot || v.result < 1 || v.result > 3) revert InvalidContext();
        _authorize(e.terms.verifier, v.nonce, v.expiry, _digest(keccak256(abi.encode(VERIFICATION_TYPEHASH, v))), signature);
        e.verification = Result(v.result);
        emit VerificationRecorded(v.escrowId, v.result, v.evidenceRoot);
    }
    function propose(uint256 id, bool release, bytes32 criterionHash, bytes32 reasonHash, bytes32[] calldata criterionProof) external lock {
        Escrow storage e = _escrow(id);
        if (msg.sender != e.sponsor) revert Unauthorized();
        if (e.status != Status.Submitted || e.proposal != Outcome.None) revert InvalidState();
        if (block.timestamp >= e.terms.proposalDeadline) revert InvalidTime();
        if (e.verification == Result.None || e.verification == Result.Inconclusive || reasonHash == 0) revert InvalidContext();
        if (release && e.verification != Result.Pass) revert InvalidContext();
        if (!release && !_criterion(e.terms.criteriaRoot, criterionHash, criterionProof)) revert InvalidContext();
        e.proposal = release ? Outcome.Release : Outcome.Refund;
        e.proposalReason = reasonHash;
        e.proposalCriterion = criterionHash;
        emit ProposalRecorded(id, uint8(e.proposal), criterionHash, reasonHash);
    }
    function challenge(uint256 id, bytes32 reasonHash) external lock {
        Escrow storage e = _escrow(id);
        if (e.status != Status.Submitted) revert InvalidState();
        if (block.timestamp >= e.terms.challengeDeadline) revert InvalidTime();
        if (reasonHash == 0) revert InvalidContext();
        if (msg.sender == e.sponsor) { if (e.sponsorChallenged) revert InvalidState(); e.sponsorChallenged = true; }
        else if (msg.sender == e.agent) { if (e.agentChallenged) revert InvalidState(); e.agentChallenged = true; }
        else revert Unauthorized();
        emit Challenged(id, msg.sender, reasonHash);
    }
    function finalizeProposal(uint256 id) external lock {
        Escrow storage e = _escrow(id);
        if (e.status != Status.Submitted || _needsReview(e)) revert InvalidState();
        if (block.timestamp < e.terms.challengeDeadline || block.timestamp >= e.terms.backupDeadline) revert InvalidTime();
        _settle(id, e, e.proposal == Outcome.Release ? Status.Released : Status.Refunded);
    }
    function adjudicate(Decision calldata d, bytes calldata signature) external lock {
        Escrow storage e = _escrow(d.escrowId);
        if (e.status != Status.Submitted || !_needsReview(e)) revert InvalidState();
        if (block.timestamp < e.terms.challengeDeadline || block.timestamp >= e.terms.backupDeadline) revert InvalidTime();
        uint8 stage = block.timestamp < e.terms.primaryDeadline ? 1 : 2;
        address authority = stage == 1 ? e.terms.primaryReviewer : e.terms.backupReviewer;
        if (d.stage != stage || d.authority != authority) revert Unauthorized();
        if ((stage == 1 && e.primaryReviewed) || (stage == 2 && e.backupReviewed)) revert InvalidState();
        if (d.taskHash != e.terms.taskHash || d.manifestHash != e.terms.manifestHash || d.policyHash != e.terms.policyHash || d.submissionHash != e.submissionHash
            || d.evidenceRoot != e.evidenceRoot || d.token != e.terms.token || d.amount != e.terms.reward || d.outcome < 1 || d.outcome > 3 || d.reasonHash == 0) revert InvalidContext();
        address recipient = d.outcome == uint8(Outcome.Release) ? e.agent : d.outcome == uint8(Outcome.Refund) ? e.sponsor : address(0);
        if (d.recipient != recipient) revert InvalidContext();
        _authorize(authority, d.nonce, d.expiry, _digest(keccak256(abi.encode(DECISION_TYPEHASH, d))), signature);
        if (stage == 1) e.primaryReviewed = true; else e.backupReviewed = true;
        emit ReviewRecorded(d.escrowId, authority, stage, d.outcome, d.reasonHash);
        if (d.outcome != uint8(Outcome.Unresolved)) _settle(d.escrowId, e, d.outcome == uint8(Outcome.Release) ? Status.Released : Status.Refunded);
    }
    function refundNoSubmission(uint256 id) external lock {
        Escrow storage e = _escrow(id);
        if (e.status != Status.Funded && e.status != Status.Reserved) revert InvalidState();
        if (block.timestamp < e.terms.submissionDeadline) revert InvalidTime();
        _settle(id, e, Status.Refunded);
    }
    function timeout(uint256 id) external lock {
        Escrow storage e = _escrow(id);
        if (e.status != Status.Submitted) revert InvalidState();
        if (block.timestamp < e.terms.backupDeadline) revert InvalidTime();
        _settle(id, e, Status.UnresolvedTimeout);
    }
    function needsReview(uint256 id) external view returns (bool) { return _needsReview(_escrow(id)); }
    function _needsReview(Escrow storage e) private view returns (bool) {
        return e.sponsorChallenged || e.agentChallenged || e.proposal == Outcome.None || e.verification == Result.None || e.verification == Result.Inconclusive;
    }
    function _settle(uint256 id, Escrow storage e, Status status) private {
        e.status = status;
        uint256 primaryFee = e.primaryReviewed ? e.terms.primaryFee : 0;
        uint256 backupFee = e.backupReviewed ? e.terms.backupFee : 0;
        uint256 refund = uint256(e.terms.primaryFee) + e.terms.backupFee - primaryFee - backupFee;
        address recipient = status == Status.Released ? e.agent : e.sponsor;
        _transfer(e.terms.token, recipient, e.terms.reward);
        _transfer(e.terms.token, e.terms.primaryReviewer, primaryFee);
        _transfer(e.terms.token, e.terms.backupReviewer, backupFee);
        _transfer(e.terms.token, e.sponsor, refund);
        emit Settled(id, uint8(status), recipient, e.terms.reward, primaryFee, backupFee, refund);
    }
    function _transfer(address token, address to, uint256 amount) private {
        if (amount != 0) _callToken(token, abi.encodeCall(IPolicyToken.transfer, (to, amount)));
    }
    function _callToken(address token, bytes memory data) private {
        (bool ok, bytes memory result) = token.call(data);
        if (!ok || (result.length != 0 && (result.length != 32 || !abi.decode(result, (bool))))) revert TransferFailed();
    }
    function _criterion(bytes32 root, bytes32 leaf, bytes32[] calldata proof) private pure returns (bool) {
        if (leaf == 0 || proof.length > 32) return false;
        for (uint256 i; i < proof.length; ++i) leaf = leaf < proof[i] ? keccak256(abi.encodePacked(leaf, proof[i])) : keccak256(abi.encodePacked(proof[i], leaf));
        return leaf == root;
    }
    function _escrow(uint256 id) private view returns (Escrow storage e) {
        e = records[id];
        if (e.sponsor == address(0)) revert MissingEscrow();
    }
    function _digest(bytes32 structHash) private view returns (bytes32) { return keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR(), structHash)); }
    function _authorize(address authority, uint256 nonce, uint64 expiry, bytes32 digest, bytes calldata signature) private {
        if (block.timestamp >= expiry) revert InvalidTime();
        if (usedNonces[authority][nonce]) revert NonceUsed();
        if (signature.length != 65) revert InvalidSignature();
        bytes32 r; bytes32 s; uint8 v;
        assembly { r := calldataload(signature.offset) s := calldataload(add(signature.offset, 32)) v := byte(0, calldataload(add(signature.offset, 64))) }
        if (uint256(s) > HALF_ORDER || (v != 27 && v != 28) || ecrecover(digest, v, r, s) != authority) revert InvalidSignature();
        usedNonces[authority][nonce] = true;
    }
}
