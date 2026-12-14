import { AppError } from '../../core/errors.js';
import { defaultNetworkProfile, validateNetworkProfile } from '../../core/networks/profile.js';

export async function readNetworkProfile(db, networkId) {
  const fallback = defaultNetworkProfile(networkId);
  const { rows } = await db.query('SELECT version,profile,updated_at FROM network_profile_drafts WHERE network_id=$1', [networkId]);
  return rows[0] ? { networkId, version: Number(rows[0].version), profile: rows[0].profile, updatedAt: rows[0].updated_at }
    : { networkId, version: 0, profile: fallback, updatedAt: null };
}

export async function saveNetworkProfile(db, { networkId, expectedVersion, profile, actorId }) {
  const validated = validateNetworkProfile(networkId, profile);
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || expectedVersion >= Number.MAX_SAFE_INTEGER) throw new AppError('Invalid profile version', 400, 'INVALID_PROFILE_VERSION');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const params = [networkId, JSON.stringify(validated), String(actorId)];
    const result = expectedVersion === 0
      ? await client.query(`INSERT INTO network_profile_drafts(network_id,profile,version,updated_by)
          VALUES($1,$2::jsonb,1,$3) ON CONFLICT(network_id) DO NOTHING RETURNING version,profile,updated_at`, params)
      : await client.query(`UPDATE network_profile_drafts SET profile=$2::jsonb,version=version+1,
          updated_by=$3,updated_at=now() WHERE network_id=$1 AND version=$4 RETURNING version,profile,updated_at`, [...params, expectedVersion]);
    const row = result.rows[0];
    if (!row) throw new AppError('Profile changed. Reload before saving.', 409, 'NETWORK_PROFILE_CONFLICT');
    await client.query('INSERT INTO network_profile_audit(network_id,version,profile,actor_id) VALUES($1,$2,$3::jsonb,$4)',
      [networkId, row.version, JSON.stringify(row.profile), String(actorId)]);
    await client.query('COMMIT');
    return { networkId, version: Number(row.version), profile: row.profile, updatedAt: row.updated_at };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
}
