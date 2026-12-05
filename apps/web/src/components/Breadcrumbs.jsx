import { createContext, useContext, useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "../features/auth/AuthProvider.jsx";
import { breadcrumbsFor } from "../app/navigation.js";
const BreadcrumbContext = createContext(null);
export function BreadcrumbProvider({ children }) {
  const [entity, setEntity] = useState(null);
  return (
    <BreadcrumbContext.Provider value={{ entity, setEntity }}>
      {children}
    </BreadcrumbContext.Provider>
  );
}
// Register a name from data the page already fetched. No breadcrumb API requests.
export function BreadcrumbEntity({ kind, label }) {
  const { setEntity } = useContext(BreadcrumbContext) || {};
  const location = useLocation();
  useEffect(() => {
    if (!setEntity || !label) return;
    const value = { key: location.key, kind, label };
    setEntity(value);
    return () => setEntity((current) => (current === value ? null : current));
  }, [setEntity, location.key, kind, label]);
  return null;
}
export default function Breadcrumbs() {
  const location = useLocation(),
    { user } = useAuth();
  const { entity } = useContext(BreadcrumbContext);
  const entities =
    entity?.key === location.key ? { [entity.kind]: entity.label } : {};
  const items = breadcrumbsFor(
    location.pathname,
    location.search,
    user,
    entities,
  );
  return <BreadcrumbTrail items={items} />;
}
export function BreadcrumbTrail({ items }) {
  if (!items.length) return null;
  return (
    <nav aria-label="Breadcrumb" className="breadcrumbs">
      <ol>
        {items.map((item, index) => (
          <li key={index}>
            {index > 0 && (
              <span aria-hidden="true" className="breadcrumb-separator">
                /
              </span>
            )}
            {item.to ? (
              <Link to={item.to}>{item.label}</Link>
            ) : (
              <span aria-current="page">{item.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
