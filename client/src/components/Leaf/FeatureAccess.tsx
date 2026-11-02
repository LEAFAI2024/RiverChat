import { Alert, Button } from '@librechat/client';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import type { LeafFeaturePermissionType } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { useAuthContext } from '~/hooks/AuthContext';
import useLocalize from '~/hooks/useLocalize';

function isImplementedFeature(permissionType: LeafFeaturePermissionType) {
  return permissionType !== PermissionTypes.LEAF_CALENDAR;
}

export function useFeatureAccess(
  permissionType: LeafFeaturePermissionType,
  leafOnly = false,
  emailRAndDEnabled = false,
) {
  const { isAuthenticated, user } = useAuthContext();
  const canUse = useHasAccess({ permissionType, permission: Permissions.USE });
  const canRead = useHasAccess({ permissionType, permission: Permissions.READ });
  const implemented = isImplementedFeature(permissionType);
  const hasRAndDEmailAccess = emailRAndDEnabled && permissionType === PermissionTypes.LEAF_EMAIL;
  return (
    implemented &&
    isAuthenticated &&
    (!leafOnly || user?.provider === 'leaf') &&
    (hasRAndDEmailAccess || (canUse && canRead))
  );
}

export default function FeatureAccess({
  permissionType,
  leafOnly = false,
  emailRAndDEnabled = false,
  children,
}: {
  permissionType: LeafFeaturePermissionType;
  leafOnly?: boolean;
  emailRAndDEnabled?: boolean;
  children: ReactNode;
}) {
  const hasAccess = useFeatureAccess(permissionType, leafOnly, emailRAndDEnabled);
  const { isAuthenticated, user, roles, roleLoadFailed, retryRoles } = useAuthContext();
  const localize = useLocalize();
  if (!hasAccess) {
    if (
      isImplementedFeature(permissionType) &&
      isAuthenticated &&
      (!leafOnly || user?.provider === 'leaf') &&
      roleLoadFailed
    ) {
      return (
        <Alert variant="error" className="m-4">
          <p>{localize('com_ui_leaf_roles_load_failed')}</p>
          <Button variant="outline" size="sm" className="mt-2" onClick={retryRoles}>
            {localize('com_ui_retry')}
          </Button>
        </Alert>
      );
    }
    if (
      isImplementedFeature(permissionType) &&
      isAuthenticated &&
      (!leafOnly || user?.provider === 'leaf') &&
      user?.role != null &&
      !roles?.[user.role]
    ) {
      return (
        <p role="status" className="p-4">
          {localize('com_ui_loading')}
        </p>
      );
    }
    return (
      <div className="p-4">
        <Alert variant="warning">{localize('com_ui_leaf_feature_denied')}</Alert>
      </div>
    );
  }
  return <>{children}</>;
}
