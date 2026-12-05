import { useEffect, useRef, useState } from "react";
import Breadcrumbs, { BreadcrumbProvider } from "./Breadcrumbs.jsx";
import { navigationLabel, navigationScope } from "../app/navigation.js";
import {
  Link,
  NavLink,
  Outlet,
  useNavigate,
  useLocation,
} from "react-router-dom";
import { useAction } from "../api/hooks.js";
import { useAuth } from "../features/auth/AuthProvider.jsx";
import { dashboardRole, features } from "../app/access.js";
import { Badge, Button, Status } from "./ui.jsx";
import logo from "../assets/home/ec4c9.png";
import home from "../assets/home/81627.svg";
import fuel from "../assets/home/9cae5.svg";
import team from "../assets/home/f6635.svg";
import reports from "../assets/home/1d4c4.svg";
import settings from "../assets/home/c0ce9.svg";

const icons = { home, fuel, team, reports, settings, orders: reports };

export default function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef(null),
    content = useRef(null);
  const focusScope = navigationScope(location.pathname, location.search);
  useEffect(() => {
    setMenuOpen(false);
    content.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [focusScope]);
  const action = useAction();
  const links = [
    { path: "/home", label: "Home", icon: "home" },
    ...features
      .filter((feature) => feature.show(user))
      .sort((a, b) =>
        user.role === "EMPLOYEE"
          ? ["/attendance", "/shifts", "/orders"].indexOf(a.path) -
            ["/attendance", "/shifts", "/orders"].indexOf(b.path)
          : 0,
      ),
  ];
  return (
    <BreadcrumbProvider>
      <div className="shell">
        <a href="#content" className="skip">
          Skip to content
        </a>
        <aside
          className="sidebar"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setMenuOpen(false);
              menuButton.current?.focus();
            }
          }}
        >
          <div className="sidebar-top">
            <Link className="sidebar-brand" to="/home">
              <img src={logo} alt="" />
              <span>
                SmartStation<small>ENERGY &amp; LOGISTICS</small>
              </span>
            </Link>
            <button
              ref={menuButton}
              type="button"
              className="button-ui mobile-menu"
              aria-expanded={menuOpen}
              aria-controls="main-navigation"
              onClick={() => setMenuOpen((open) => !open)}
            >
              {menuOpen ? "Close menu" : "Menu"}
            </button>
          </div>
          <nav
            id="main-navigation"
            aria-label="Main navigation"
            data-open={menuOpen}
          >
            {links.map(({ path, icon }) => (
              <NavLink key={path} to={path} end={path === "/home"}>
                <img src={icons[icon]} alt="" />
                {navigationLabel(path, user)}
              </NavLink>
            ))}
          </nav>
        </aside>
        <div className="workspace">
          <header className="workspace-header">
            <span className="workspace-name">Ma7atati</span>
            <div className="actions">
              <Link className="identity" to="/profile">
                {user.name}
                <small>{dashboardRole(user)}</small>
              </Link>
              <Button
                disabled={action.pending}
                onClick={() =>
                  action.run(async () => {
                    await logout();
                    navigate("/", { replace: true });
                  })
                }
              >
                Sign out
              </Button>
            </div>
          </header>
          <main id="content" tabIndex={-1} ref={content}>
            <Breadcrumbs />
            <Status action={action} />
            <Outlet />
          </main>
          <footer className="workspace-footer">
            SmartStation OS <Badge>{dashboardRole(user)}</Badge>
          </footer>
        </div>
      </div>
    </BreadcrumbProvider>
  );
}
