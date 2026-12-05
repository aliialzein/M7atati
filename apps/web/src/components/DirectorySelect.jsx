import { useEffect, useState } from "react";
import { query } from "../api/client.js";
import { useResource } from "../api/hooks.js";
import { Button, Field } from "./ui.jsx";

// Paginated authoritative lookup, including inactive historical assignments.
// Native search/select controls preserve keyboard and mobile behavior.
export default function DirectorySelect({
  label,
  path,
  collection,
  filters = {},
  value,
  onChange,
  unassigned = true,
}) {
  const [text, setText] = useState(""),
    [search, setSearch] = useState(""),
    [page, setPage] = useState(1);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(text.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [text]);
  useEffect(() => {
    if (!value) setText("");
  }, [value]);
  const result = useResource(
    query(path, { ...filters, search, page, limit: 20 }),
  );
  const options = result.data?.[collection] || [];
  return (
    <div className="directory-select">
      <Field label={`${label} search`}>
        <input
          type="search"
          value={text}
          maxLength={128}
          placeholder="Name or ID"
          onChange={(e) => setText(e.target.value)}
        />
      </Field>
      <Field label={label}>
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-busy={result.loading}
        >
          <option value="">All {label.toLowerCase()}s</option>
          {unassigned && (
            <option value="unassigned">Unassigned {label.toLowerCase()}</option>
          )}
          {value &&
            value !== "unassigned" &&
            !options.some((o) => String(o.id) === String(value)) && (
              <option value={value}>Selected #{value}</option>
            )}
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name} (#{o.id}){o.isActive === false ? " · Inactive" : ""}
            </option>
          ))}
        </select>
      </Field>
      {result.loading && (
        <small role="status">Loading {label.toLowerCase()} options…</small>
      )}
      {result.error && (
        <p role="alert">
          Could not load options. <Button onClick={result.reload}>Retry</Button>
        </p>
      )}
      {result.data?.pagination?.totalPages > 1 && (
        <div className="actions">
          <Button
            disabled={page <= 1 || result.loading}
            onClick={() => setPage((p) => p - 1)}
            aria-label={`Previous ${label} options`}
          >
            Previous options
          </Button>
          <small>
            Page {page} / {result.data.pagination.totalPages}
          </small>
          <Button
            disabled={
              page >= result.data.pagination.totalPages || result.loading
            }
            onClick={() => setPage((p) => p + 1)}
            aria-label={`Next ${label} options`}
          >
            Next options
          </Button>
        </div>
      )}
    </div>
  );
}
