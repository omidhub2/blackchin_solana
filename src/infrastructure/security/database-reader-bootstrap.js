// Run inside the caller's transaction, over verified TLS. Never log arguments.
// Neon needs the plaintext value; bind it into a transaction-local setting so
// neither the client SQL text nor top-level pg_stat_statements contains it.
export const READER_PASSWORD_SQL = `DO $reader$ BEGIN
  EXECUTE format('ALTER ROLE blackchin_dashboard_review_reader LOGIN PASSWORD %L',
    current_setting('blackchin.reader_bootstrap_password'));
EXCEPTION WHEN OTHERS THEN
  RAISE EXCEPTION USING ERRCODE=SQLSTATE, MESSAGE='Private reader password initialization failed';
END $reader$`;
export async function initializeReaderPassword(db,password){
  if(typeof password!=='string'||!/^([a-f0-9]{64})$/.test(password))throw new Error('Generated reader credential required');
  const settings=Object.fromEntries((await db.query(`SELECT name,setting FROM pg_settings WHERE name IN
    ('pg_stat_statements.track','log_statement','log_min_duration_statement','log_parameter_max_length_on_error')`)).rows.map(row=>[row.name,row.setting]));
  if(!['top','none'].includes(settings['pg_stat_statements.track'])||settings.log_statement!=='none'||settings.log_min_duration_statement!=='-1')throw new Error('Private bootstrap requires top-level statistics and statement logging disabled');
  await db.query('SET LOCAL log_parameter_max_length_on_error=0');
  await db.query("SELECT set_config('blackchin.reader_bootstrap_password',$1,true)",[password]);
  await db.query(READER_PASSWORD_SQL);
}
