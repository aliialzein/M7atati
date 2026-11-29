# Local QA evidence archive

The cash-MVP QA history and seven final submission documents are preserved in a private local `M7atati_QA_Archive` directory alongside the repository. Versioned archives retain earlier contents. They are not part of a source-code commit and must not be uploaded: raw evidence can contain private fixture credentials or authentication state.

`Final_Submission/` contains the final documents. `Historical_QA/` preserves original repository-relative `outputs/` and `qa/` paths. `Execution_Evidence/` and `Temporary_QA_Tooling/` hold verified category copies. `Cleanup_Manifest/` records paths, SHA-256 verification and dispositions. Consult the private archive's index for the particular version; local archive locations are not deployment configuration.

References to `outputs/qa-m7atati/execution/` in domain documents are historical archive locators. No application runtime, CI job or ordinary test depends on the archived one-off runners. The permanent opt-in timestamp verifier may create new ignored results under that path when explicitly invoked; its source remains in `apps/api/tests/database/`.

Permanent tests, fixtures, provisioning and reconciliation scripts, the supported QA seed command and its modules remain in `apps/api/` and `apps/web/`. The credential-bearing local `qa-test-data.md` is retained privately and ignored by Git; obtain fixture credentials through the local test custodian. Do not seed or alter an existing QA database during repository cleanup.

Consolidated functional results are 269 cases: 259 latest Pass, zero latest Fail and ten Blocked. Raw historical results are 255 Pass, two Fail and twelve Blocked. The final reports retain the requirement to inspect Word pagination/clipping before submission. Passing automation is not production acceptance. Stripe remains disabled; permanent recovery email delivery remains unconfigured.
