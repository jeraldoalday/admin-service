import { useState, type ReactNode } from 'react';
import { useActor } from '@/app/sessionContext';
import { useLiveQuery } from '@/app/store';
import { DataTable, Pagination } from '@/components/DataTable';
import { Badge, EmptyState, ErrorNotice, Field, FieldGroup, Modal, Toolbar } from '@/components/ui';
import {
  permissions as permissionsApi,
  teams,
  toErrorMessage,
  TEAM_PERMISSIONS,
  type EffectivePermissions,
  type TeamMemberView,
  type TeamPermission,
  type TeamRole,
} from '@/domain';
import { formatDate, humanizePermission } from '@/lib/format';

export function MembersTab({
  teamId,
  canManageMembers,
  canManagePermissions,
  isOwner,
  canPromoteToAdmin,
}: {
  teamId: string;
  canManageMembers: boolean;
  canManagePermissions: boolean;
  isOwner: boolean;
  canPromoteToAdmin: boolean;
}): ReactNode {
  const actor = useActor();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<string | null>(null);
  const [editingPermissions, setEditingPermissions] = useState<TeamMemberView | null>(null);

  const result = useLiveQuery(() =>
    teams.listTeamMembers(actor, teamId, { page, pageSize: 10, search }),
  );

  function changeRole(userId: string, role: TeamRole): void {
    setError(null);
    try {
      teams.updateMemberRole(actor, teamId, userId, role);
    } catch (caught) {
      setError(toErrorMessage(caught));
    }
  }

  function removeMember(userId: string): void {
    setError(null);
    try {
      teams.removeMember(actor, teamId, userId);
      setPendingRemoval(null);
    } catch (caught) {
      setError(toErrorMessage(caught));
    }
  }

  return (
    <>
      <Toolbar>
        <Field label="Search members">
          <input
            type="search"
            value={search}
            placeholder="Name or email"
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
        </Field>
      </Toolbar>

      <ErrorNotice error={error} />

      {result.items.length === 0 ? (
        <EmptyState>
          {search.trim() ? 'No members match this search.' : 'This team has no members.'}
        </EmptyState>
      ) : (
        <DataTable columns={['Member', 'Email', 'Team role', 'Joined', '']}>
          {result.items.map((member) => (
            <tr key={member.userId}>
              <td>
                {member.displayName}
                {member.userId === actor.id && <span className="cell--tag">you</span>}
              </td>
              <td className="cell--muted">{member.email}</td>
              <td>
                {/* Changing an owner's role away from OWNER is owner-only too, the mirror of
                    promoting someone into it: the domain layer refuses it for anyone else, so
                    a non-owner gets the read-only badge here instead of a select that only
                    errors the moment they touch it. Changing an admin's role away from ADMIN
                    needs every permission ADMIN carries by default, the mirror of promoting
                    someone into it, so the same badge stands in for a caller who can't. */}
                {canManageMembers &&
                !(member.role === 'OWNER' && !isOwner) &&
                !(member.role === 'ADMIN' && !canPromoteToAdmin) ? (
                  <select
                    aria-label={`Team role for ${member.displayName}`}
                    value={member.role}
                    onChange={(event) => changeRole(member.userId, event.target.value as TeamRole)}
                  >
                    {/* Promoting to OWNER is owner-only, and promoting to ADMIN requires
                        already holding every permission ADMIN carries by default; the domain
                        layer refuses either one, but there is no reason to offer an option
                        that only errors. */}
                    {(isOwner || member.role === 'OWNER') && <option value="OWNER">OWNER</option>}
                    {(canPromoteToAdmin || member.role === 'ADMIN') && (
                      <option value="ADMIN">ADMIN</option>
                    )}
                    <option value="MEMBER">MEMBER</option>
                  </select>
                ) : (
                  <Badge tone={member.role === 'MEMBER' ? 'neutral' : 'accent'}>
                    {member.role}
                  </Badge>
                )}
              </td>
              <td className="cell--muted">{formatDate(member.createdAt)}</td>
              <td className="cell--actions">
                {canManagePermissions && (
                  <button
                    type="button"
                    className="button button--ghost"
                    onClick={() => setEditingPermissions(member)}
                  >
                    Permissions
                  </button>
                )}
                {canManageMembers &&
                  !(member.role === 'OWNER' && !isOwner) &&
                  !(member.role === 'ADMIN' && !canPromoteToAdmin) &&
                  (pendingRemoval === member.userId ? (
                    <>
                      <button
                        type="button"
                        className="button button--danger"
                        onClick={() => removeMember(member.userId)}
                      >
                        Confirm remove
                      </button>
                      <button
                        type="button"
                        className="button button--ghost"
                        onClick={() => setPendingRemoval(null)}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="button button--ghost"
                      onClick={() => setPendingRemoval(member.userId)}
                    >
                      Remove
                    </button>
                  ))}
              </td>
            </tr>
          ))}
        </DataTable>
      )}

      <Pagination result={result} onPageChange={setPage} />

      {editingPermissions && (
        <PermissionsDialog
          teamId={teamId}
          member={editingPermissions}
          onClose={() => setEditingPermissions(null)}
        />
      )}
    </>
  );
}

/**
 * Grants extend a member beyond their role's defaults. Permissions their role already carries
 * are shown checked and locked — there is nothing to grant, and nothing a grant could remove.
 */
function PermissionsDialog({
  teamId,
  member,
  onClose,
}: {
  teamId: string;
  member: TeamMemberView;
  onClose: () => void;
}): ReactNode {
  const actor = useActor();
  const current: EffectivePermissions | null = useLiveQuery(() => {
    try {
      return permissionsApi.getEffectivePermissions(actor, teamId, member.userId);
    } catch {
      return null;
    }
  });
  const own = useLiveQuery(() => permissionsApi.getOwnPermissions(actor, teamId));

  const [selected, setSelected] = useState<TeamPermission[]>(
    () => current?.grantedPermissions ?? [],
  );
  // What can be newly checked here: the domain refuses a grant beyond what the granter holds
  // themselves, so a permission neither the actor's own effective set nor this member's
  // existing grants cover would only round-trip as an error.
  const grantableByActor = new Set([
    ...own.effectivePermissions,
    ...(current?.grantedPermissions ?? []),
  ]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  function toggle(permission: TeamPermission, checked: boolean): void {
    setSaved(false);
    setSelected((previous) =>
      checked ? [...previous, permission] : previous.filter((item) => item !== permission),
    );
  }

  function save(): void {
    setError(null);
    try {
      permissionsApi.setMemberPermissionGrants(actor, teamId, member.userId, selected);
      setSaved(true);
    } catch (caught) {
      setError(toErrorMessage(caught));
    }
  }

  const rolePermissions = current?.rolePermissions ?? [];

  return (
    <Modal title={`Permissions for ${member.displayName}`} onClose={onClose}>
      <p className="modal__lede">
        Their team role is <strong>{member.role}</strong>, which carries{' '}
        {rolePermissions.length === 0 ? 'no permissions' : `${rolePermissions.length} permissions`}{' '}
        by default. Grants below are additive.
      </p>

      <div className="permission-grid">
        {TEAM_PERMISSIONS.map((permission) => {
          const fromRole = rolePermissions.includes(permission);
          const beyondActor = !fromRole && !grantableByActor.has(permission);
          return (
            <label key={permission} className="checkbox">
              <input
                type="checkbox"
                checked={fromRole || selected.includes(permission)}
                disabled={fromRole || beyondActor}
                onChange={(event) => toggle(permission, event.target.checked)}
              />
              <span>
                {humanizePermission(permission)}
                {fromRole && <span className="cell--tag">from role</span>}
                {beyondActor && <span className="cell--tag">not held</span>}
              </span>
            </label>
          );
        })}
      </div>

      <ErrorNotice error={error} />
      {saved && <p className="notice notice--success">Permissions updated.</p>}

      <div className="form__actions">
        <button type="button" className="button button--ghost" onClick={onClose}>
          Close
        </button>
        <button type="button" className="button button--primary" onClick={save}>
          Save grants
        </button>
      </div>
    </Modal>
  );
}

export function OwnPermissionsSummary({ teamId }: { teamId: string }): ReactNode {
  const actor = useActor();
  const own = useLiveQuery(() => permissionsApi.getOwnPermissions(actor, teamId));

  return (
    <FieldGroup label="Your effective permissions">
      <p className="permission-summary">
        {own.effectivePermissions.length === 0
          ? 'None — you can view this team but not change it.'
          : own.effectivePermissions.map(humanizePermission).join(', ')}
      </p>
    </FieldGroup>
  );
}
