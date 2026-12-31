import importlib.util,subprocess,unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location('management_deploy',Path(__file__).with_name('deploy-management.py'))
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
class DiagnosticSafety(unittest.TestCase):
 def test_enrollment_stage_and_code_are_allowlisted(self):
  error=subprocess.CalledProcessError(1,['runuser'],stderr='{"enrollmentPhase":"insert_identity","errorCode":"23502","message":"private-value"}')
  output=module.safe_failure(error)
  self.assertIn('insert_identity',output);self.assertIn('23502',output);self.assertNotIn('private-value',output)
  error.stderr='{"enrollmentPhase":"private-value","errorCode":"secret-data"}'
  self.assertNotIn('private-value',module.safe_failure(error));self.assertNotIn('secret-data',module.safe_failure(error))
 def test_database_error_hides_stderr_and_command_secrets(self):
  module.PHASE='management_schema'
  error=subprocess.CalledProcessError(1,['psql','postgres://secret-value'],stderr='ERROR: permission denied; private-password-value')
  output=module.safe_failure(error)
  self.assertIn('management_schema',output);self.assertIn('PERMISSION_DENIED',output)
  self.assertNotIn('private-password-value',output);self.assertNotIn('secret-value',output)
 def test_file_error_hides_sensitive_filename(self):
  result=module.safe_failure(FileNotFoundError(2,'private response','private-key-name'))
  self.assertIn('errno',result);self.assertNotIn('private',result)
 def test_unknown_failure_hides_message(self):
  self.assertNotIn('private-value',module.safe_failure(RuntimeError('private-value')))
if __name__=='__main__':unittest.main()
