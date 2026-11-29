import { useState } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import { useAction } from "../../api/hooks.js";
import { useAuth } from "./AuthProvider.jsx";
import { dashboardHome } from "../../app/access.js";
import { Status } from "../../components/ui.jsx";
import Canopy from "./Canopy.jsx";
import "./AuthForm.css";
import logo from "../../assets/logo-pump.svg";
import emblem from "../../assets/emblem-drop.svg";
import eye from "../../assets/eye.svg";
import arrow from "../../assets/arrow-right.svg";
import { registrationError } from "./registration.js";

export default function AuthForm({ registerMode = false }) {
  const { user, authenticate, register } = useAuth();
  const location = useLocation();
  const [validation, setValidation] = useState("");
  const [visible, setVisible] = useState(false);
  const action = useAction();
  if (user) return <Navigate to={dashboardHome(user)} replace />;
  return (
    <div className="signin">
      <header className="header">
        <div className="header__inner">
          <Link to="/" className="brand">
            <span className="brand__logo">
              <img src={logo} alt="" width="11" height="12" />
            </span>
            <span className="brand__title">
              SmartStation <small className="eyebrow">OS</small>
            </span>
          </Link>
        </div>
      </header>
      <main className="main">
        <div className="main__inner">
          <div className="intro">
            <span className="intro__emblem">
              <img src={emblem} alt="" width="14" height="18" />
            </span>
            <p className="eyebrow intro__eyebrow">SmartStation OS</p>
            <h1 className="intro__title">
              {registerMode ? "Create your account" : "Welcome back"}
            </h1>
            <p className="intro__sub">
              {registerMode
                ? "Register a Customer account to order fuel at a station."
                : "Sign in to your M7atati account."}
            </p>
          </div>
          <div className="card">
            {location.state?.passwordChange && (
              <p role="status" className="notice success">
                {location.state.passwordChange === "success"
                  ? "Password changed. Sign in with your new password."
                  : "The password change may have succeeded. Sign in with your new password; if it is rejected, try your previous password. The change has not been repeated automatically."}
              </p>
            )}
            <form
              className="form"
              noValidate={registerMode}
              onSubmit={(event) => {
                event.preventDefault();
                const fields = Object.fromEntries(
                  new FormData(event.currentTarget),
                );
                if (registerMode) {
                  const error = registrationError(fields);
                  setValidation(error);
                  if (error) return;
                  action.run(() =>
                    register({
                      name: fields.name.trim(),
                      email: fields.email.trim(),
                      password: fields.password,
                    }),
                  );
                } else action.run(() => authenticate(fields));
              }}
            >
              {registerMode && (
                <label className="field">
                  <span className="field__label">Full name</span>
                  <input
                    className="input"
                    name="name"
                    autoComplete="name"
                    maxLength={128}
                    required
                  />
                </label>
              )}
              <label className="field">
                <span className="field__label">Email address</span>
                <input
                  className="input"
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  maxLength={254}
                />
              </label>
              <div className="field">
                <label className="field__label" htmlFor="password">
                  Password
                </label>
                <div className="field__control">
                  <input
                    id="password"
                    className="input input--has-action"
                    type={visible ? "text" : "password"}
                    name="password"
                    autoComplete={
                      registerMode ? "new-password" : "current-password"
                    }
                    maxLength={72}
                    required
                  />
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={visible ? "Hide password" : "Show password"}
                    aria-pressed={visible}
                    onClick={() => setVisible(!visible)}
                  >
                    <img src={eye} alt="" width="17" height="12" />
                  </button>
                </div>
              </div>
              {registerMode && (
                <label className="field">
                  <span className="field__label">Confirm password</span>
                  <input
                    className="input"
                    type="password"
                    name="confirmPassword"
                    aria-label="Confirm password"
                    aria-describedby="registration-password-help"
                    autoComplete="new-password"
                    required
                    maxLength={72}
                  />
                  <small id="registration-password-help">
                    Use 12–72 characters, including uppercase, lowercase, a
                    number and a symbol.
                  </small>
                </label>
              )}
              {validation && (
                <p className="notice error" role="alert">
                  {validation}
                </p>
              )}
              <Status action={action} />
              <button
                className="button"
                type="submit"
                disabled={action.pending}
              >
                {action.pending
                  ? "Please wait…"
                  : registerMode
                    ? "Create Account"
                    : "Sign in"}
                <img src={arrow} alt="" width="12" height="12" />
              </button>
            </form>
            {!registerMode && (
              <p>
                <Link to="/forgot-password">Forgot Password?</Link>
              </p>
            )}
            <p>
              {registerMode ? "Already registered? " : "New to M7atati? "}
              <Link to={registerMode ? "/login" : "/register"}>
                {registerMode ? "Sign In" : "Create Account"}
              </Link>
            </p>
          </div>
          <figure className="illustration">
            <Canopy />
          </figure>
        </div>
      </main>
      <footer className="footer">
        <div className="footer__inner">
          <span className="footer__text">SmartStation OS</span>
        </div>
      </footer>
    </div>
  );
}
