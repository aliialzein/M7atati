# Ma7atati API

The API runs on Express, TypeScript, Prisma, and PostgreSQL. The React application is in the sibling `apps/web/` workspace.

Install dependencies with `npm ci` at the repository root, then configure `apps/api/.env` from the example. See the root setup instructions for explicit Prisma commands. Do not initialize or reseed an already populated database. From this directory, start the API with `npm run dev`, or build it and run `npm start`.

- [Full-stack setup](../../README.md)
- [HTTP contracts, roles, and permissions](docs/frontend-api-guide.md)
- [Backend script inventory](docs/api-scripts-audit.md)

Customer ordering, Stripe sandbox setup, delivery demonstrations, fulfillment rules and test commands: [order/payment workflow](docs/stripe-payments.md).
