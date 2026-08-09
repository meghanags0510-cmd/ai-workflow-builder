const { Pool } = require('pg');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

/**
 * Layer 1 check: is `userId` a member of `orgId`, and does their role meet
 * `minRole` ('viewer' < 'editor' < 'owner')? Always scoped to org_id so a
 * role match in one org can never authorize action in another org.
 */
const ROLE_RANK = { viewer: 0, editor: 1, owner: 2 };

async function requireOrgRole(client, userId, orgId, minRole) {
  const { rows } = await client.query(
    `select role from org_members where user_id = $1 and org_id = $2`,
    [userId, orgId]
  );
  if (rows.length === 0) {
    throw new HttpError(403, 'Not a member of this organization');
  }
  const role = rows[0].role;
  if (ROLE_RANK[role] < ROLE_RANK[minRole]) {
    throw new HttpError(403, `Requires ${minRole}+ role, caller has ${role}`);
  }
  return role;
}

module.exports = { pool, HttpError, requireOrgRole, ROLE_RANK };
