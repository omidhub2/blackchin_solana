import {assertHdDestination} from '../../../src/core/wallets/child-destination.js';
import {fail} from './auth.mjs';
export async function assertWalletDestination(db, user, account, to, normalize = value => value) {
  if (Number(account.account_index) === 0) return;
  const rows = (await db.query("SELECT public_key FROM walwel_accounts WHERE user_id=$1 AND root_id=$2 AND network=$3 AND account_index=0 AND kind='hd_child'", [user.id, account.root_id, account.network])).rows;
  assertHdDestination({index:account.account_index,to,childZero:rows.length===1?rows[0].public_key:null,normalize,error:fail});
}
