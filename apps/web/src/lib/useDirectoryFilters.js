import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";

// The URL is the applied filter state, including when viewing a detail and back.
export function useDirectoryFilters(selectionKey) {
  const [params, setParams] = useSearchParams();
  const [text, setText] = useState(params.get("search") || "");
  const timer = useRef();
  const latestChange = useRef();
  const applied = params.get("search") || "";
  useEffect(() => {
    setText(applied);
    clearTimeout(timer.current);
  }, [applied]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const change = (key, value, resetPage = true) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (value !== "" && value !== null) next.set(key, String(value));
      else next.delete(key);
      if (resetPage) next.delete("page");
      return next;
    });
  latestChange.current = change;
  const search = (value) => {
    setText(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(
      () => latestChange.current("search", value.trim()),
      300,
    );
  };
  const reset = () => {
    clearTimeout(timer.current);
    setText("");
    setParams((current) => {
      const next = new URLSearchParams();
      if (current.has(selectionKey))
        next.set(selectionKey, current.get(selectionKey));
      return next;
    });
  };
  return {
    params,
    text,
    search,
    change,
    reset,
    page: Number(params.get("page") || 1),
    setPage: (page) => change("page", page, false),
  };
}
