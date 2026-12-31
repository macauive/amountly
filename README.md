
# Amountly

Amountly is an AI-assisted accounting workspace for people who want clear financial next steps without needing to think like an accountant.

The production roadmap is now focused on a V1 loop:

- Track money in through invoices and payments.
- Track money out through bills and expenses.
- Keep clients, projects, and categories organized.
- Surface dashboard next steps that can later be powered by AI.
- Prepare clean records for reports and tax exports.

Advanced ERP-style modules such as payroll, inventory, team approvals, purchase orders, and full ledger accounting remain in the codebase for later phases, but they are not the primary production surface.

The original Figma project is available at https://www.figma.com/design/OdNWnKLo6NSmp5qzVaOKSR/ERP-System-for-SMEs.

## Running the code

Run `npm i` to install the dependencies.

Run `npm run dev` to start the development server.

## Validation and release

Use Node 22.13 or later and PostgreSQL tooling with `pg_config`, `initdb` and `pg_ctl` on the local machine. Run as an ordinary user with permission to start temporary PostgreSQL clusters.

- `npm test` runs the source-level CommonJS and TypeScript tests, including disposable database fixtures.
- `npm run check` runs TypeScript, those tests, database security and both upgrade rehearsals, a Render-mode production build and the bundled receipt worker tests. Use a clean checkout without production environment files.
- [Audit implementation and rollout](docs/audit-implementation.md) describes the required database changes, limits and browser checks.
