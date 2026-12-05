import { Children, cloneElement, isValidElement, useId, useState } from "react";
import { statusTone, columnAlignment } from "../lib/presentation.js";
import { beirutToday } from "../lib/attendance-report.js";
import { Link } from "react-router-dom";

export function Title({ title, description, children }) {
  return (
    <header className="page-title">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {children && <div className="actions">{children}</div>}
    </header>
  );
}
export function Card({
  title,
  description,
  action,
  children,
  className = "",
  ...props
}) {
  return (
    <section className={`panel ${className}`} {...props}>
      {title && (
        <header className="panel-header">
          <div>
            <h2>{title}</h2>
            {description && <p>{description}</p>}
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  );
}
export function Button(buttonProps) {
  const {
    children,
    to,
    primary,
    danger,
    pending,
    className = "",
    ...props
  } = buttonProps;
  const reserveProgress = Object.hasOwn(buttonProps, "pending");
  const style = `button-ui${primary ? " primary" : ""}${danger ? " danger" : ""} ${className}`;
  const disabled = props.disabled || pending;
  return to ? (
    <Link
      className={style}
      to={to}
      {...props}
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? -1 : props.tabIndex}
      onClick={(event) => {
        if (disabled) event.preventDefault();
        else props.onClick?.(event);
      }}
    >
      {children}
    </Link>
  ) : (
    <button
      type="button"
      className={style}
      {...props}
      disabled={disabled}
      aria-busy={pending || undefined}
    >
      {reserveProgress && (
        <span
          className={pending ? "loading-dot" : "loading-placeholder"}
          aria-hidden="true"
        />
      )}
      {children}
    </button>
  );
}
export function Field({ label, children, help, error }) {
  const generated = useId();
  const [nativeError, setNativeError] = useState("");
  const controls = Children.toArray(children);
  const control = controls.find(
    (child) =>
      isValidElement(child) &&
      ["input", "select", "textarea", "output"].includes(child.type),
  );
  const id = control?.props.id || generated;
  const message = error || nativeError;
  const described =
    [
      control?.props["aria-describedby"],
      help ? `${id}-help` : null,
      message ? `${id}-error` : null,
    ]
      .filter(Boolean)
      .join(" ") || undefined;
  return (
    <label className="field-ui" htmlFor={id}>
      <span>
        {label}
        {control?.props.required && (
          <span aria-hidden="true" className="required-indicator">
            {" "}
            *
          </span>
        )}
      </span>
      {controls.map((child) =>
        child === control
          ? cloneElement(child, {
              id,
              "aria-describedby": described,
              "aria-invalid": message ? true : child.props["aria-invalid"],
              onInvalid: (event) => {
                setNativeError(event.currentTarget.validationMessage);
                child.props.onInvalid?.(event);
              },
              onChange: (event) => {
                setNativeError("");
                child.props.onChange?.(event);
              },
            })
          : child,
      )}
      {help && <small id={`${id}-help`}>{help}</small>}
      {message && (
        <small className="field-error" id={`${id}-error`} role="alert">
          {message}
        </small>
      )}
    </label>
  );
}
export function Badge({ children, tone = "" }) {
  return (
    <span className={`badge ${tone || statusTone(children)}`}>{children}</span>
  );
}
export function Status({ action }) {
  return (
    <>
      {action.error && (
        <div className="notice error" role="alert">
          {typeof action.error === "string"
            ? action.error
            : action.error.message}
          {action.error.errors?.length > 0 && (
            <ul>
              {action.error.errors.map((error, index) => (
                <li key={index}>{error.message}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {action.success && (
        <p className="notice success" role="status">
          {action.success}
        </p>
      )}
    </>
  );
}
export function Resource({ result, children }) {
  const hasData = result.data !== undefined && result.data !== null;
  return (
    <div className="resource" aria-busy={!!result.loading}>
      {result.loading && !hasData && (
        <p className="notice loading-state" role="status">
          <span className="loading-dot" aria-hidden="true" /> Loading?
        </p>
      )}
      {result.error && (
        <div className="notice error" role="alert">
          <p>{result.error.message}</p>
          {hasData && (
            <p>
              Showing the last loaded information. Refresh before taking action.
            </p>
          )}
          <Button onClick={result.reload} disabled={result.loading}>
            Try again
          </Button>
        </div>
      )}
      {hasData ? children(result.data) : null}
      {result.loading && hasData && (
        <p className="refresh-state" role="status">
          Refreshing information?
        </p>
      )}
    </div>
  );
}
export function Table({
  columns,
  rows,
  empty = "No records found. Try adjusting or clearing the filters.",
  caption,
}) {
  if (!rows.length)
    return (
      <p className="empty" role="status">
        {empty}
      </p>
    );
  return (
    <div
      className="table-wrap"
      tabIndex={0}
      role="region"
      aria-label={`${columns[0]} table`}
    >
      <table>
        <caption className="sr-only">
          {caption || `${columns[0]} records`}
        </caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col" className={columnAlignment(column)}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ id, cells }) => (
            <tr key={id}>
              {cells.map((cell, index) => (
                <td
                  key={columns[index]}
                  className={columnAlignment(columns[index])}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function Pagination({ data, page, setPage }) {
  if (!data || (data.totalPages <= 1 && page === 1)) return null;
  return (
    <nav className="pagination" aria-label="Pagination">
      <Button disabled={page <= 1} onClick={() => setPage(page - 1)}>
        Previous
      </Button>
      <span>
        {data.totalPages === 0
          ? "No matching records"
          : page > data.totalPages
            ? `Page ${page} ? ${data.totalPages} pages available`
            : `Page ${page} of ${data.totalPages}`}
      </span>
      <Button
        disabled={page >= data.totalPages}
        onClick={() => setPage(page + 1)}
      >
        Next
      </Button>
    </nav>
  );
}
export function DateFields({ from, to, onChange, max, historical = false }) {
  const upper = historical ? beirutToday() : max;
  const endLabel = historical
    ? "To (inclusive, Beirut)"
    : "To (exclusive, Beirut)";
  return (
    <>
      <Field label="From (Beirut)">
        <input
          aria-label="From"
          type={historical ? "date" : "datetime-local"}
          max={to && (!upper || to < upper) ? to : upper}
          value={from}
          onChange={(event) => onChange("from", event.target.value)}
        />
      </Field>
      <Field label={endLabel}>
        <input
          aria-label={endLabel}
          type={historical ? "date" : "datetime-local"}
          min={from || undefined}
          max={upper}
          value={to}
          onChange={(event) => onChange("to", event.target.value)}
        />
      </Field>
    </>
  );
}
