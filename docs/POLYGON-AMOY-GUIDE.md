# Polygon Amoy — basic credential storing + life cycle (baby steps)

What this does, only two things:
1. **Storing** — when an auditor issues a credential, its hash, scores,
   issue/expiry dates and status are stored in the
   `GreenTrustCredential` contract on Polygon Amoy testnet.
   Hotel documents stay off-chain in MongoDB.
2. **Life cycle** — issue (Active) → guest QR verify reads the contract →
   expiry shows Expired → auditor revoke shows Revoked → issuing a new
   credential marks the old one Superseded.

## Step 1: Wallet (yours, testnet only)
1. Install MetaMask, create a NEW wallet for this project.
2. Write the seed phrase on paper. Never share it or the private key.
3. Add network manually: name `Polygon Amoy`,
   RPC `https://rpc-amoy.polygon.technology`, chain ID `80002`,
   symbol `POL`, explorer `https://amoy.polygonscan.com`.

## Step 2: Free test POL
Copy your wallet address, open https://faucet.polygon.technology,
select Polygon Amoy, paste address, request tokens.
Backup: https://faucets.chain.link/polygon-amoy
Wait until MetaMask shows test POL. Never buy anything for testnet.

## Step 3: Put the issuer key in backend/.env (local only)
MetaMask → account details → export private key for THIS testnet wallet.
In `backend/.env` set:
```
ISSUER_PRIVATE_KEY=<paste here, never commit, never send to anyone>
POLYGON_RPC_URL=https://rpc-amoy.polygon.technology
POLYGON_MIN_PRIORITY_FEE_GWEI=30
```
Use the official RPC above. Backup RPCs can be unstable
("no available upstreams"); if a transaction fails that way, check
Polygonscan before retrying — it may already have succeeded.
Amoy rejects priority fees below 25 gwei ("gas tip cap 1, minimum
needed 25000000000"), so deploy and backend writes default to 30 gwei.

## Step 4: Deploy the contract
From the project root folder:
```
npm install
npm run contracts:test
npm run contracts:deploy:amoy
```
It prints the contract address and a Polygonscan link. Open the link —
that page is your proof the registry exists on Polygon.

## Step 5: Switch the backend to Polygon
In `backend/.env`:
```
CHAIN_MODE=polygon-amoy
POLYGON_RPC_URL=https://rpc-amoy.polygon.technology
POLYGON_MIN_PRIORITY_FEE_GWEI=30
CREDENTIAL_CONTRACT_ADDRESS=<address printed in Step 4>
```
Restart backend, processor and frontend as usual.

## Step 6: Issue and show proof
1. Login as auditor, select the hotel, click **Issue credential**.
2. Credential page now shows Network = Polygon Amoy, contract address,
   transaction hash, and **View on Polygonscan**.
3. Click it: Polygonscan shows the successful transaction that stored
   the credential. Show this to your teacher.
4. Scan/open the guest QR: status is read back from the contract.

## Step 7: Life-cycle demo
- **Revoke:** auditor clicks Revoke → new Polygonscan transaction →
  QR page shows Revoked.
- **Replace:** issue again → old credential becomes Superseded on-chain,
  new one is Active.
- **Expire:** after the expiry date (182 days), QR shows Expired
  automatically; no transaction needed.

## Backup plan
Set `CHAIN_MODE=local-mock` and restart: the full demo works offline
with no wallet, exactly as before.

## Honest limits
Testnet, not mainnet. Blockchain proves the credential was not changed
after issue; it cannot prove a document was true — AI checking and
auditor review happen before issue.
