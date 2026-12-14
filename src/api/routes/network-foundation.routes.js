import { AppError } from '../../core/errors.js';
import { networkById, networkCatalog } from '../../core/networks/catalog.js';
import { defaultNetworkProfile } from '../../core/networks/profile.js';
import { readNetworkProfile, saveNetworkProfile } from '../../infrastructure/database/network-profile.repository.js';

export function registerTenantNetworkRoutes(app, { scope, services }) {
  app.get('/networks', { preHandler: scope }, async request => networkCatalog(services(request).deps.network));
  app.get('/networks/:networkId', { preHandler: scope }, async request => {
    networkById(request.params.networkId);
    return networkCatalog(services(request).deps.network).items.find(row => row.id === request.params.networkId);
  });
}

export function registerDashboardNetworkRoutes(app, { auth, admin, secondApprover, limiter, services }) {
  const enabled = () => process.env.MULTI_CORE_PROFILE_DRAFTS_ENABLED === 'true';
  app.get('/networks', { preHandler: auth }, async request => ({
    ...networkCatalog(services(request).deps.network), profileDraftsEnabled: enabled()
  }));
  app.get('/networks/:networkId/profile', { preHandler: auth }, async request => {
    const networkId = networkById(request.params.networkId).id;
    const catalog = networkCatalog(services(request).deps.network);
    const editable = enabled() && networkId !== catalog.currentNetworkId;
    return { ...(enabled() ? await readNetworkProfile(services(request).deps.db, networkId)
      : { networkId, version: 0, profile: defaultNetworkProfile(networkId), updatedAt: null }),
    editable, draftOnly: true, affectsRuntime: false };
  });
  app.patch('/networks/:networkId/profile', { preHandler: [auth, admin, secondApprover, limiter] }, async request => {
    const networkId = networkById(request.params.networkId).id;
    if (!enabled()) throw new AppError('Profile drafts require migration 0030 and explicit operator activation', 409, 'NETWORK_PROFILE_DRAFTS_DISABLED');
    if (networkId === networkCatalog(services(request).deps.network).currentNetworkId) {
      throw new AppError('The running Solana configuration is managed by its existing deployment', 409, 'LEGACY_RUNTIME_CONFIG_PROTECTED');
    }
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['expectedVersion', 'profile'].includes(key))) {
      throw new AppError('Expected profile and version', 400, 'INVALID_NETWORK_PROFILE');
    }
    return { ...await saveNetworkProfile(services(request).deps.db, { networkId, expectedVersion: body.expectedVersion,
      profile: body.profile, actorId: request.dashboard.user.id }), draftOnly: true, affectsRuntime: false };
  });
}
