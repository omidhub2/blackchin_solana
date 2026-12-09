import { AppError } from '../../core/errors.js';

export function isSecondApprover(user, env = process.env) {
  const email=env.DASHBOARD_SECOND_APPROVER_EMAIL?.trim().toLowerCase();
  return Boolean(email && user?.role==='admin' && user.email?.trim().toLowerCase()===email);
}
export async function requireSecondApprover(request) {
  if (!isSecondApprover(request.dashboard?.user)) throw new AppError('Only the designated second administrator may approve',403,'SECOND_APPROVER_REQUIRED');
}
