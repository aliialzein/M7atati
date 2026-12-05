import { resourceState, failedResource } from "../lib/resource-state.js";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./client.js";

export function useResource(
  path,
  { publicRead = false, scope = "", keepPreviousData = false } = {},
) {
  const [result, setResult] = useState(null);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api(path, {
      signal: controller.signal,
      public: publicRead,
    }).then(
      (data) => {
        if (!controller.signal.aborted)
          setResult({ path, revision, scope, data });
      },
      (error) => {
        if (!controller.signal.aborted)
          setResult((current) =>
            failedResource(current, { path, revision, scope }, error),
          );
      },
    );
    return () => controller.abort();
  }, [path, revision, publicRead, scope]);
  return {
    ...resourceState(result, path, revision, scope, { keepPreviousData }),
    reload,
  };
}

export function useAction() {
  const [state, setState] = useState({});
  const pending = useRef(false);
  async function run(action, success) {
    if (pending.current) return false;
    pending.current = true;
    setState({ pending: true });
    try {
      await action();
      setState({ success });
      return true;
    } catch (error) {
      setState({ error });
      return false;
    } finally {
      pending.current = false;
    }
  }
  return {
    ...state,
    run,
    clear: () => {
      if (!pending.current) setState({});
    },
  };
}
