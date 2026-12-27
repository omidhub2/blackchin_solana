# BSC Child fee sponsorship

The existing Child address signs the BEP-20 transfer. MegaFuel submits it against a
private policy funded by its own HD wallet's Child 0. The API requests sponsorship
only when the source has the requested tokens and is short of BNB for the standard
transfer. The receiver must be the same root's active Child 0. One private policy
and one Child 0 can be configured per BSC runtime.

Create a BSC Mainnet private policy following the
[NodeReal sponsor guidelines](https://docs.nodereal.io/docs/megafuel-sponsor-guidelines).
Set the Funding Address to Child 0. Limit eligible senders to the intended Children,
contract calls to `transfer(address,uint256)`, and token recipients to Child 0.
Set a finite total budget and daily and per-address limits. Verify the policy and
funding instructions with the provider before funding it.

Deploy matching EVM API, worker, and signer code. Leave the following optional
setting absent until the policy is ready. Set it in the protected BSC API and
worker JSON configurations:

```json
{
  "bscFeeSponsorship": {
    "policyId": "<private policy UUID>",
    "childZeroAddress": "<existing BSC Child 0 address>",
    "apiKeyFile": "<protected NodeReal API key file>"
  }
}
```

Give the API and worker identities read access to the key file with no public
access. The signer needs only the matching code. Keep the same policy available
until all of its signed transfers have reconciled. The transfer review shows the
network fee estimate and Child 0 as payer when eligible. Provider charges settle
against the prefunded policy. They are separate from the sender's on-chain receipt
fee. No wallet recreation or database migration is required.
