/** HD children may sweep only to the active Child 0 of their own root. */
export const CHILD_DESTINATION_RESTRICTED = 'CHILD_DESTINATION_RESTRICTED';
export function assertHdDestination({ index, hot = false, to, childZero, normalize = value => value, error }) {
  if (hot || Number(index) === 0) return;
  if (!Number.isSafeInteger(Number(index)) || Number(index) < 1 || !childZero || normalize(to) !== normalize(childZero)) {
    throw error('Child accounts can only send to Child 0 of the same HD wallet.', CHILD_DESTINATION_RESTRICTED, 403);
  }
}
export async function assertNetworkChildDestination({ db, table, networkId, tenantId, account, to, normalize, error }) {
  if (!['evm_accounts', 'tron_accounts', 'ton_accounts'].includes(table)) throw new TypeError('Invalid account table');
  if (Number(account.account_index) === 0) return;
  const rows = (await db.query(`SELECT address FROM ${table} WHERE network_id=$1 AND tenant_id=$2 AND root_id=$3 AND account_index=0 AND status='active' AND NOT is_hot`, [networkId, tenantId, account.root_id])).rows;
  assertHdDestination({ index: account.account_index, to, childZero: rows.length === 1 ? rows[0].address : null, normalize, error });
}
