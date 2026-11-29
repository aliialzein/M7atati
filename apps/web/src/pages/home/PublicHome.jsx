import { Link } from "react-router-dom";
import { useAuth } from "../../features/auth/AuthProvider.jsx";
import { Button } from "../../components/ui.jsx";
import logo from "../../assets/logo-pump.svg";
import "./PublicHome.css";

export default function PublicHome() {
  const { user } = useAuth();
  return (
    <div className="public-home">
      <header className="public-header">
        <Link className="public-brand" to="/">
          <img src={logo} alt="" />
          M7atati
        </Link>
        <nav aria-label="Public navigation">
          {!user && <Button to="/register">Register</Button>}
          <a href="#customers">For customers</a>
          <a href="#operations">Station operations</a>
          <Button to={user ? "/home" : "/login"} primary>
            {user ? "My dashboard" : "Sign In"}
          </Button>
        </nav>
      </header>
      <main>
        <section className="public-hero">
          <div>
            <p className="eyebrow">CONNECTED STATION OPERATIONS</p>
            <h1>
              Your station.
              <br />
              Working together.
            </h1>
            <p>
              M7atati brings fuel station teams and customers into one connected
              platform, with clear access to the information that matters to
              each role.
            </p>
            <Button to={user ? "/home" : "/login"} primary>
              {user ? "Open your dashboard" : "Sign In to M7atati"}
            </Button>
          </div>
          <div className="public-mark" aria-hidden="true">
            <img src={logo} alt="" />
            <span>M7atati</span>
            <small>A clearer view of your station.</small>
          </div>
        </section>
        <div className="public-services">
          <section id="customers">
            <p className="eyebrow">FOR CUSTOMERS</p>
            <h2>Your account, in view.</h2>
            <p>
              Sign in to view your recent fuel orders and their current status
              in your personal dashboard.
            </p>
          </section>
          <section id="operations">
            <p className="eyebrow">FOR STATION TEAMS</p>
            <h2>One place to coordinate.</h2>
            <p>
              Authorized teams can access station information, attendance,
              orders and historical reports, with access tailored to their
              responsibilities.
            </p>
          </section>
        </div>
      </main>
      <footer>
        <Link className="public-brand" to="/">
          M7atati
        </Link>
        <p>Smart fuel station management.</p>
        <span>Built around your role.</span>
      </footer>
    </div>
  );
}
