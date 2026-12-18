// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title GreenTrustCredential
/// @notice Tamper-evident registry for GreenTrust sustainability credentials.
/// @dev Only hashes, scores, timestamps and status go on-chain.
///      Hotel documents and extracted evidence stay off-chain (privacy).
///      Blockchain prevents tampering after issuance; it cannot make a
///      false document true (oracle problem) — evidence checking and
///      auditor review happen before issuance.
contract GreenTrustCredential {
    enum Status { None, Active, Revoked, Superseded }

    struct Credential {
        bytes32 hotelIdHash;
        bytes32 credentialHash;
        uint16 performanceScore; // 0-10000 (score * 100)
        uint16 trustScore;       // 0-10000 (score * 100)
        uint16 coveragePercent;  // 0-10000 (percent * 100)
        uint64 issuedAt;
        uint64 expiresAt;
        address verifier;
        Status status;
        bytes32 supersededBy;
    }

    address public owner;
    mapping(address => bool) public issuers;
    mapping(bytes32 => Credential) private credentials;

    event CredentialIssued(
        bytes32 indexed credentialId,
        bytes32 indexed hotelIdHash,
        bytes32 credentialHash,
        uint16 performanceScore,
        uint16 trustScore,
        uint64 issuedAt,
        uint64 expiresAt,
        address verifier
    );
    event CredentialRevoked(bytes32 indexed credentialId, string reasonCode, address verifier);
    event CredentialSuperseded(bytes32 indexed oldCredentialId, bytes32 indexed newCredentialId);
    event IssuerUpdated(address indexed issuer, bool allowed);

    modifier onlyOwner() {
        require(msg.sender == owner, "only owner");
        _;
    }

    modifier onlyIssuer() {
        require(issuers[msg.sender] || msg.sender == owner, "only issuer");
        _;
    }

    constructor() {
        owner = msg.sender;
        issuers[msg.sender] = true;
    }

    function setIssuer(address issuer, bool allowed) external onlyOwner {
        issuers[issuer] = allowed;
        emit IssuerUpdated(issuer, allowed);
    }

    function issueCredential(
        bytes32 credentialId,
        bytes32 hotelIdHash,
        bytes32 credentialHash,
        uint16 performanceScore,
        uint16 trustScore,
        uint16 coveragePercent,
        uint64 issuedAt,
        uint64 expiresAt
    ) external onlyIssuer {
        require(credentials[credentialId].status == Status.None, "already issued");
        require(expiresAt > issuedAt, "expiry must be after issue");
        require(performanceScore <= 10000 && trustScore <= 10000 && coveragePercent <= 10000, "score out of range");

        credentials[credentialId] = Credential({
            hotelIdHash: hotelIdHash,
            credentialHash: credentialHash,
            performanceScore: performanceScore,
            trustScore: trustScore,
            coveragePercent: coveragePercent,
            issuedAt: issuedAt,
            expiresAt: expiresAt,
            verifier: msg.sender,
            status: Status.Active,
            supersededBy: bytes32(0)
        });

        emit CredentialIssued(
            credentialId, hotelIdHash, credentialHash,
            performanceScore, trustScore, issuedAt, expiresAt, msg.sender
        );
    }

    function revokeCredential(bytes32 credentialId, string calldata reasonCode) external onlyIssuer {
        Credential storage credential = credentials[credentialId];
        require(credential.status == Status.Active, "not active");
        credential.status = Status.Revoked;
        emit CredentialRevoked(credentialId, reasonCode, msg.sender);
    }

    function supersedeCredential(bytes32 oldCredentialId, bytes32 newCredentialId) external onlyIssuer {
        Credential storage oldCredential = credentials[oldCredentialId];
        require(oldCredential.status == Status.Active, "old not active");
        require(credentials[newCredentialId].status == Status.Active, "new not active");
        oldCredential.status = Status.Superseded;
        oldCredential.supersededBy = newCredentialId;
        emit CredentialSuperseded(oldCredentialId, newCredentialId);
    }

    function verifyCredential(bytes32 credentialId)
        external
        view
        returns (bool exists, bool active, bool expired, bool revoked, bool superseded)
    {
        Credential storage credential = credentials[credentialId];
        exists = credential.status != Status.None;
        expired = exists && block.timestamp > credential.expiresAt;
        revoked = credential.status == Status.Revoked;
        superseded = credential.status == Status.Superseded;
        active = credential.status == Status.Active && !expired;
    }

    function getCredential(bytes32 credentialId) external view returns (Credential memory) {
        return credentials[credentialId];
    }
}
