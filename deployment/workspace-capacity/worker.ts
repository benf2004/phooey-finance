// No fetch handler, management token, tenant keys or customer data bindings.
// Only release slots explicitly staged and verified by the operator.
type Env = {
  CONTROL: D1Database;
  RESERVE: {
    id: string;
    ledger: string;
    invoices: string;
    financeHash: string;
    invoiceHash: string;
  }[];
  EXPECTED_WORKSPACES: number;
};

const free = `SELECT count(*) FROM workspaces w
  JOIN budget_households h ON h.id=w.id
  JOIN routable_workspaces r ON r.workspace=w.id
  WHERE w.owner IS NULL AND h.owner IS NULL AND h.state='ready'
    AND h.binding='BUDGET_DB_'||replace(w.id,'-','_')`;

// Eligibility and the free count are evaluated in the same write statement.
// The existing product_switch trigger enforces generation and resource identity,
// activates both products together and initializes their schedules.
const eligible = `SELECT w.id, j.value AS slot FROM json_each(?1) j
  JOIN workspaces w ON w.id=json_extract(j.value,'$.id')
  JOIN budget_households h ON h.id=w.id
  WHERE w.id GLOB 'spare[0-9][0-9][0-9]' AND w.origin='@'||w.id
    AND w.owner IS NULL AND h.owner IS NULL AND h.state='ready'
    AND h.binding='BUDGET_DB_'||w.id
    AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE workspace=w.id)
    AND 2=(SELECT count(*) FROM product_routes WHERE workspace=w.id
      AND generation=0 AND state='draining' AND target IS NULL
      AND resource IS NULL AND fingerprint IS NULL)`;

const status = `SELECT (${free}) AS ready, (SELECT count(*) FROM (${eligible})) AS staged,
  (SELECT count(*) FROM workspaces) AS total`;
const activate = `INSERT INTO product_switch
  SELECT 'activate',id,'@'||id,1,'shared','shared',
    'phooey-group-finance-spares','phooey-group-invoicer-spares',
    json_extract(slot,'$.ledger'),json_extract(slot,'$.invoices'),
    json_extract(slot,'$.financeHash'),json_extract(slot,'$.invoiceHash')
  FROM (${eligible})
  WHERE (SELECT count(*) FROM workspaces)=?2
  ORDER BY id LIMIT (SELECT CASE WHEN n<2 THEN 4-n ELSE 0 END FROM (SELECT (${free}) n))`;

export default {
  async scheduled(_event: ScheduledController, env: Env) {
    const ids = new Set(env.RESERVE.map((s) => s.id));
    if (!ids.size || ids.size > 12 || ids.size !== env.RESERVE.length)
      throw Error("Invalid workspace reserve");
    const slots = JSON.stringify(env.RESERVE);
    const check = env.CONTROL.prepare(status).bind(slots);
    const [before, , after] = await env.CONTROL.batch<{
      ready: number;
      staged: number;
      total: number;
    }>([
      check,
      env.CONTROL.prepare(activate).bind(slots, env.EXPECTED_WORKSPACES),
      check,
    ]);
    const { ready, staged, total } = after.results[0];
    if (total !== env.EXPECTED_WORKSPACES)
      throw Error("Workspace inventory changed. Verify the deployment.");
    console.log("workspace.capacity", {
      ready,
      staged,
      activated: ready - before.results[0].ready,
    });
    if (staged === 0)
      console.warn("Workspace reserve exhausted. Review the group limit.");
  },
} satisfies ExportedHandler<Env>;
