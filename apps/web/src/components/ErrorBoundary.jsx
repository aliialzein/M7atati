import { Component } from "react";
import { reportDiagnostic } from "../lib/diagnostics.js";
export class ErrorBoundary extends Component {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    reportDiagnostic("ui.render.failed");
  }
  render() {
    return this.state.failed ? (
      <main className="panel">
        <h1>Something went wrong</h1>
        <p>Please reload the page and try again.</p>
        <button className="button-ui" onClick={() => window.location.reload()}>
          Reload page
        </button>
      </main>
    ) : (
      this.props.children
    );
  }
}
