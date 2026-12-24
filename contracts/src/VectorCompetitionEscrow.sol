// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface ICompetitionToken {
    function balanceOf(address owner) external view returns (uint256);
    function transfer(address receiver, uint256 amount) external returns (bool);
    function transferFrom(address owner, address receiver, uint256 amount) external returns (bool);
}

/// @notice Competition escrow generation 4 (policy set vector-mvp-provisional@4; local Anvil and Base Sepolia only).
/// @dev Four ways to an end. Each pays exactly the reward, once, to an address the outcome allows:
///   settle   an appointed reviewer whose turn it is signs an outcome. It executes at once.
///   propose  from the end of the challenge window, the agreement's proposer signs an outcome. It becomes executable 48 hours
///            later, by anyone, unless a reviewer settles differently first. Silence lets it stand.
///   release  in an agreement for one participant at a time, the sponsor and the attestor both sign a payment. It executes at once,
///            at any time.
///   refund   without a proposal, anyone can return the reward to the sponsor 5 days after the challenge window. With one, only
///            30 days after it became executable, so that a token that refuses the recipient cannot lock the reward.
/// The proposer is the attestor named at funding. Without one it is the sponsor, only in the judgment lane and only to pay.
/// Reviewer turns after challengeEnd, half-open, without gaps or overlaps. Objective lane: either reviewer, throughout. Judgment
/// lane: primary [0, 1 day), backup [1, 2 days), primary [2, 3.5 days), backup from 3.5 days. Turns end after 5 days, or when a
/// later proposal becomes executable. If the attestor withdraws and thereby cancels a proposal, they last at least 48 hours more. An objective agreement can name no reviewers; then nobody can overrule its attestor.
/// Trust: this contract checks who signed, for which agreement and outcome, and when. It cannot know who took part or whose work is
/// right. A reviewer in their turn, or an attestor nobody contradicts for 48 hours, can name any recipient except the parties
/// themselves. The attestor can withdraw from an agreement (retireAttestor), which also cancels its waiting proposal: that is
/// how a stolen attestor key is stopped. No role can change terms, amounts or tokens, pause an agreement or upgrade the contract.
contract VectorCompetitionEscrow {
    /// TimeoutRefunded: no outcome was executed in time. It makes no eligibility ruling.
    /// UnresolvedRefunded: a signed refund because verification that could change the outcome stayed unresolved.
    enum Status { None, Funded, Paid, Refunded, TimeoutRefunded, UnresolvedRefunded }
    enum Lane { None, Objective, Judgment }

    /// What the sponsor funds. `primary` and `backup` are both set or, in an objective agreement with an attestor, both zero.
    struct Terms {
        bytes32 manifest;
        uint128 reward;
        address primary;
        address backup;
        address attestor;
        uint64 submissionEnd;
        uint64 reviewSeconds;
        uint64 challengeSeconds;
        Lane lane;
        bool exclusive;
    }

    struct Escrow {
        address sponsor;
        bytes32 manifest;
        uint128 reward;
        address primary;
        address backup;
        /// The attestor agreed at funding. It keeps its address here after it withdrew (`attestorRetired`).
        address attestor;
        uint64 submissionEnd;
        uint64 challengeEnd;
        Lane lane;
        bool exclusive;
        bool attestorRetired;
        Status status;
        /// When the waiting proposal becomes executable; zero without one.
        uint64 readyAt;
        /// The digest its proposer signed.
        bytes32 proposal;
        /// Set when a waiting proposal was cancelled: until then at least, the other authorities can act (see deadlineOf).
        uint64 extendedTo;
    }

    struct Resolution {
        bytes32 escrowId;
        bytes32 resolutionHash;
        bytes32 artifactHash;
        address recipient;
        uint8 outcome;
    }

    error InvalidEscrow();
    error InvalidResolution();
    error IncorrectTransfer();
    error WrongNetwork();
    event Funded(bytes32 indexed escrowId, address indexed sponsor, bytes32 indexed manifest, uint128 reward);
    event Settled(bytes32 indexed escrowId, Status status, address recipient, bytes32 resolutionHash, bytes32 artifactHash);
    event Proposed(bytes32 indexed escrowId, address indexed proposer, uint8 outcome, address recipient, bytes32 resolutionHash,
        bytes32 artifactHash, uint64 readyAt);
    event AttestorRetired(bytes32 indexed escrowId, address indexed attestor);

    string public constant VERSION = "vector-competition-escrow/4";
    uint64 public constant STAGE_LENGTH = 1 days;
    uint64 public constant AUTHORIZATION_LENGTH = 2 days;
    uint64 public constant RECOVERY_TURN = 36 hours;
    uint64 public constant TERMINAL_DELAY = 5 days;
    uint64 public constant PROPOSAL_DELAY = 2 days;
    uint64 public constant EXECUTION_LENGTH = 30 days;
    bytes32 private constant DOMAIN = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    // One type for each kind of authorization: a signature for one can never be used as another.
    bytes32 private constant RESOLUTION = keccak256("Resolution(bytes32 escrowId,bytes32 resolutionHash,bytes32 artifactHash,address recipient,uint8 outcome)");
    bytes32 private constant PROPOSAL = keccak256("Proposal(bytes32 escrowId,bytes32 resolutionHash,bytes32 artifactHash,address recipient,uint8 outcome)");
    bytes32 private constant RELEASE = keccak256("Release(bytes32 escrowId,bytes32 resolutionHash,bytes32 artifactHash,address recipient,uint8 outcome)");
    bytes32 private constant RETIREMENT = keccak256("Retirement(bytes32 escrowId)");
    uint256 private constant HALF_ORDER = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    ICompetitionToken public immutable token;
    mapping(bytes32 => Escrow) private escrows;
    bool private entered;

    constructor(address asset) {
        if (block.chainid != 31337 && block.chainid != 84532) revert WrongNetwork();
        if (asset.code.length == 0) revert InvalidEscrow();
        token = ICompetitionToken(asset);
    }

    modifier nonReentrant() {
        if (entered) revert InvalidEscrow();
        entered = true;
        _;
        entered = false;
    }

    function fund(Terms calldata terms) external nonReentrant returns (bytes32 id) {
        id = keccak256(abi.encode(msg.sender, terms.manifest));
        bool reviewed = terms.primary != address(0) && terms.backup != address(0);
        bool attested = terms.attestor != address(0);
        if (escrows[id].status != Status.None || terms.manifest == bytes32(0) || terms.reward == 0 || terms.lane == Lane.None
            || terms.submissionEnd <= block.timestamp || terms.submissionEnd > type(uint64).max - 100 * 365 days
            || terms.reviewSeconds < 1 hours || terms.reviewSeconds > 30 days || terms.challengeSeconds < 1 hours || terms.challengeSeconds > 30 days
            || (reviewed ? terms.primary == terms.backup || terms.primary == msg.sender || terms.backup == msg.sender
                : terms.primary != terms.backup || !attested || terms.lane != Lane.Objective)
            || (attested && (terms.attestor == msg.sender || terms.attestor == terms.primary || terms.attestor == terms.backup))) {
            revert InvalidEscrow();
        }
        Escrow storage agreement = escrows[id];
        agreement.sponsor = msg.sender;
        agreement.manifest = terms.manifest;
        agreement.reward = terms.reward;
        agreement.primary = terms.primary;
        agreement.backup = terms.backup;
        agreement.attestor = terms.attestor;
        agreement.submissionEnd = terms.submissionEnd;
        agreement.challengeEnd = terms.submissionEnd + terms.reviewSeconds + terms.challengeSeconds;
        agreement.lane = terms.lane;
        agreement.exclusive = terms.exclusive;
        agreement.status = Status.Funded;
        uint256 escrowBalance = token.balanceOf(address(this));
        uint256 sponsorBalance = token.balanceOf(msg.sender);
        if (!token.transferFrom(msg.sender, address(this), terms.reward) || token.balanceOf(address(this)) != escrowBalance + terms.reward
            || sponsorBalance != token.balanceOf(msg.sender) + terms.reward) revert IncorrectTransfer();
        emit Funded(id, msg.sender, terms.manifest, terms.reward);
    }

    function getEscrow(bytes32 id) external view returns (Escrow memory) { return escrows[id]; }

    function resolutionDigest(Resolution calldata decision) public view returns (bytes32) { return digest(RESOLUTION, decision); }

    function proposalDigest(Resolution calldata decision) public view returns (bytes32) { return digest(PROPOSAL, decision); }

    function releaseDigest(Resolution calldata decision) public view returns (bytes32) { return digest(RELEASE, decision); }

    function retirementDigest(bytes32 id) public view returns (bytes32) { return typed(keccak256(abi.encode(RETIREMENT, id))); }

    /// @notice Which reviewer may settle escrow `id` at time `at`: one address, either reviewer, or nobody (zero and false).
    function authorityAt(bytes32 id, uint64 at) public view returns (address only, bool eitherReviewer) {
        Escrow storage agreement = escrows[id];
        uint64 end = deadlineOf(agreement);
        if (agreement.readyAt > end) end = agreement.readyAt;
        if (agreement.status != Status.Funded || agreement.primary == address(0) || at < agreement.challengeEnd || at >= end) return (address(0), false);
        if (agreement.lane == Lane.Objective) return (address(0), true);
        uint64 offset = at - agreement.challengeEnd;
        bool primaryTurn = offset < STAGE_LENGTH || (offset >= AUTHORIZATION_LENGTH && offset < AUTHORIZATION_LENGTH + RECOVERY_TURN);
        return (primaryTurn ? agreement.primary : agreement.backup, false);
    }

    /// @notice Whose signature `propose` accepts; zero when nobody's.
    function proposerOf(bytes32 id) public view returns (address) {
        Escrow storage agreement = escrows[id];
        if (agreement.attestor != address(0) && !agreement.attestorRetired) return agreement.attestor;
        return agreement.lane == Lane.Judgment ? agreement.sponsor : address(0);
    }

    /// @notice When anyone can return the reward to the sponsor.
    function refundOpensAt(bytes32 id) public view returns (uint64) {
        Escrow storage agreement = escrows[id];
        return agreement.readyAt == 0 ? deadlineOf(agreement) : agreement.readyAt + EXECUTION_LENGTH;
    }

    /// @notice Executes an outcome signed by a reviewer whose turn it is. Anyone can send it.
    function settle(Resolution calldata decision, uint8 v, bytes32 r, bytes32 s) external nonReentrant {
        Escrow storage agreement = escrows[decision.escrowId];
        (address only, bool either) = authorityAt(decision.escrowId, uint64(block.timestamp));
        address signer = recover(resolutionDigest(decision), v, r, s);
        if (!(either ? signer == agreement.primary || signer == agreement.backup : signer == only)) revert InvalidResolution();
        finish(agreement, decision);
    }

    /// @notice Announces an outcome signed by the agreement's proposer and starts its wait. Anyone can send it. The first one stands.
    function propose(Resolution calldata decision, uint8 v, bytes32 r, bytes32 s) external nonReentrant {
        Escrow storage agreement = escrows[decision.escrowId];
        if (agreement.status != Status.Funded || agreement.readyAt != 0 || block.timestamp < agreement.challengeEnd
            || block.timestamp >= deadlineOf(agreement)) revert InvalidResolution();
        bytes32 signed = proposalDigest(decision);
        address signer = recover(signed, v, r, s);
        if (signer != proposerOf(decision.escrowId) || (signer == agreement.sponsor && decision.outcome != 1)) revert InvalidResolution();
        outcomeOf(agreement, decision);
        agreement.proposal = signed;
        agreement.readyAt = uint64(block.timestamp) + PROPOSAL_DELAY;
        emit Proposed(decision.escrowId, signer, decision.outcome, decision.recipient, decision.resolutionHash, decision.artifactHash, agreement.readyAt);
    }

    /// @notice Executes the announced outcome after its wait. Anyone can send it, and it does not expire before a refund.
    function execute(Resolution calldata decision) external nonReentrant {
        Escrow storage agreement = escrows[decision.escrowId];
        if (agreement.status != Status.Funded || agreement.readyAt == 0 || block.timestamp < agreement.readyAt
            || proposalDigest(decision) != agreement.proposal) revert InvalidResolution();
        finish(agreement, decision);
    }

    /// @notice Pays at once when the sponsor and the attestor both sign, in an agreement for one participant at a time.
    function release(Resolution calldata decision, uint8 v, bytes32 r, bytes32 s, uint8 attestorV, bytes32 attestorR, bytes32 attestorS) external nonReentrant {
        Escrow storage agreement = escrows[decision.escrowId];
        bytes32 signed = releaseDigest(decision);
        if (agreement.status != Status.Funded || !agreement.exclusive || agreement.attestorRetired || decision.outcome != 1
            || recover(signed, v, r, s) != agreement.sponsor || recover(signed, attestorV, attestorR, attestorS) != agreement.attestor) revert InvalidResolution();
        finish(agreement, decision);
    }

    /// @notice Removes the attestor from one agreement, signed by the attestor, and cancels its proposal while that still waits.
    /// Reviewers keep their turns, and have at least 48 hours after a cancelled proposal, however late it was made. In the judgment
    /// lane the sponsor can propose for as long. Without an outcome from them the reward returns to the sponsor.
    function retireAttestor(bytes32 id, uint8 v, bytes32 r, bytes32 s) external nonReentrant {
        Escrow storage agreement = escrows[id];
        if (agreement.status != Status.Funded || agreement.attestorRetired || (agreement.readyAt != 0 && block.timestamp >= agreement.readyAt)
            || recover(retirementDigest(id), v, r, s) != agreement.attestor) revert InvalidResolution();
        agreement.attestorRetired = true;
        // With an attestor named, only the attestor could have proposed.
        if (agreement.readyAt != 0) agreement.extendedTo = uint64(block.timestamp) + PROPOSAL_DELAY;
        agreement.readyAt = 0;
        agreement.proposal = bytes32(0);
        emit AttestorRetired(id, agreement.attestor);
    }

    /// @notice Returns the reward to the sponsor when no outcome was executed in time (see refundOpensAt). Anyone can send it.
    function refundAfterTimeout(bytes32 id) external nonReentrant {
        Escrow storage agreement = escrows[id];
        if (agreement.status != Status.Funded || block.timestamp < refundOpensAt(id)) revert InvalidResolution();
        deliver(agreement, Status.TimeoutRefunded, agreement.sponsor);
        emit Settled(id, Status.TimeoutRefunded, agreement.sponsor, bytes32(0), bytes32(0));
    }

    /// When reviewers' turns and the time to propose end, unless a proposal waits for longer.
    function deadlineOf(Escrow storage agreement) private view returns (uint64) {
        uint64 end = agreement.challengeEnd + TERMINAL_DELAY;
        return agreement.extendedTo > end ? agreement.extendedTo : end;
    }

    /// The status an outcome leads to, if its recipient and artifact are ones this agreement allows for it.
    function outcomeOf(Escrow storage agreement, Resolution calldata decision) private view returns (Status) {
        address recipient = decision.recipient;
        if (decision.resolutionHash == bytes32(0)) revert InvalidResolution();
        if (decision.outcome == 1 && decision.artifactHash != bytes32(0) && recipient != address(0) && recipient != address(this)
            && recipient != address(token) && recipient != agreement.sponsor && recipient != agreement.primary
            && recipient != agreement.backup && recipient != agreement.attestor) return Status.Paid;
        if ((decision.outcome == 2 || decision.outcome == 3) && recipient == agreement.sponsor && decision.artifactHash == bytes32(0)) {
            return decision.outcome == 2 ? Status.Refunded : Status.UnresolvedRefunded;
        }
        revert InvalidResolution();
    }

    function finish(Escrow storage agreement, Resolution calldata decision) private {
        Status outcome = outcomeOf(agreement, decision);
        deliver(agreement, outcome, decision.recipient);
        emit Settled(decision.escrowId, outcome, decision.recipient, decision.resolutionHash, decision.artifactHash);
    }

    function deliver(Escrow storage agreement, Status outcome, address recipient) private {
        agreement.status = outcome;
        uint256 escrowBalance = token.balanceOf(address(this));
        uint256 recipientBalance = token.balanceOf(recipient);
        if (!token.transfer(recipient, agreement.reward) || token.balanceOf(recipient) != recipientBalance + agreement.reward
            || escrowBalance != token.balanceOf(address(this)) + agreement.reward) revert IncorrectTransfer();
    }

    function digest(bytes32 kind, Resolution calldata decision) private view returns (bytes32) {
        return typed(keccak256(abi.encode(kind, decision.escrowId, decision.resolutionHash, decision.artifactHash, decision.recipient, decision.outcome)));
    }

    function typed(bytes32 content) private view returns (bytes32) {
        bytes32 domain = keccak256(abi.encode(DOMAIN, keccak256("Vector Competition"), keccak256("4"), block.chainid, address(this)));
        return keccak256(abi.encodePacked("\x19\x01", domain, content));
    }

    /// The signer. Never zero, so an absent reviewer or attestor (zero) can never match.
    function recover(bytes32 signed, uint8 v, bytes32 r, bytes32 s) private pure returns (address signer) {
        if ((v != 27 && v != 28) || uint256(s) > HALF_ORDER) revert InvalidResolution();
        signer = ecrecover(signed, v, r, s);
        if (signer == address(0)) revert InvalidResolution();
    }
}
