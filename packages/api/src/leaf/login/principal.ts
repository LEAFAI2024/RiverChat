import type { RequestTenantSource } from '../../middleware/tenant';
import type { NativeLeafUser } from './provision';
import { nativePrincipalGuard, resolveRequestTenantId } from '../../middleware/tenant';

const timestamp = (value?: Date | string): number | undefined =>
  value instanceof Date ? value.getTime() : value === undefined ? undefined : Date.parse(value);

/** A resumed action must retain both its authenticated identity and native namespace proof. */
export function createActionPrincipalGuard(
  request: RequestTenantSource,
  nativeTenant: () => string | undefined,
): (current: NativeLeafUser) => boolean {
  const unchanged = nativePrincipalGuard(request);
  const identityTenant = resolveRequestTenantId(request);
  const contentTenant = nativeTenant();
  const principal = request.user;
  const tenantPresent = Object.prototype.hasOwnProperty.call(principal ?? {}, 'tenantId');
  const subject = principal?.idOnTheSource;
  const createdAt = timestamp(principal?.createdAt);
  return (current) =>
    unchanged() &&
    nativeTenant() === contentTenant &&
    current.tenantId === identityTenant &&
    Object.prototype.hasOwnProperty.call(current, 'tenantId') === tenantPresent &&
    current.idOnTheSource === subject &&
    timestamp(current.createdAt) === createdAt;
}
