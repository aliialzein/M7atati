import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../api/client.js";
import { useAction, useResource } from "../../api/hooks.js";
import { Status, Resource } from "../../components/ui.jsx";
import Canopy from "./Canopy.jsx";
import {
  takeRecoveryToken,
  validRecoveryToken,
  recoveryPasswordError,
  subscribeRecoveryLinks,
} from "./recovery.js";
import "./AuthForm.css";

export default function RecoveryPage({ reset = false }) {
  const [token, setToken] = useState(() =>
      reset ? takeRecoveryToken(window) : "",
    ),
    [validation, setValidation] = useState(""),
    [done, setDone] = useState(false),
    [success, setSuccess] = useState("");
  const revision = useRef(0);
  const state = useResource("/auth/recovery-status", { publicRead: true }),
    action = useAction();
  useEffect(() => {
    if (!reset) return;
    const capture = (value) => {
      revision.current++;
      setToken(value);
      setDone(false);
      setValidation("");
      setSuccess("");
      action.clear();
    };
    // Email links can change only the fragment of an already-open reset page.
    // Such navigation does not remount the component or rerun its initializer.
    return subscribeRecoveryLinks(window, capture);
  }, [reset]);
  const title = reset ? "Reset password" : "Forgot password";
  return (
    <div className="signin">
      <header className="header">
        <div className="header__inner">
          <Link className="brand" to="/">
            SmartStation OS
          </Link>
        </div>
      </header>
      <main className="main">
        <div className="main__inner">
          <div className="intro">
            <h1 className="intro__title">{title}</h1>
            <p className="intro__sub">
              {reset
                ? "Choose a new password, then sign in normally."
                : "Request a password reset email for your account."}
            </p>
          </div>
          <div className="card">
            <Resource result={state}>
              {({ available }) => (
                <>
                  {!available && (
                    <p role="alert">
                      Password recovery is not configured. Contact your
                      administrator. Email delivery is unavailable.
                    </p>
                  )}
                  {reset && !validRecoveryToken(token) && !done && (
                    <p role="alert">
                      This recovery link is missing or invalid. Request a new
                      link.
                    </p>
                  )}
                  {!done && (
                    <form
                      className="form"
                      noValidate
                      onSubmit={(e) => {
                        e.preventDefault();
                        const fields = Object.fromEntries(
                          new FormData(e.currentTarget),
                        );
                        const error = reset
                          ? recoveryPasswordError(
                              fields.password,
                              fields.confirmPassword,
                            )
                          : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
                                fields.email.trim(),
                              )
                            ? "Enter a valid email address."
                            : "";
                        setValidation(error);
                        if (
                          error ||
                          !available ||
                          (reset && !validRecoveryToken(token))
                        )
                          return;
                        const submittedRevision = revision.current;
                        action.run(async () => {
                          await api(
                            reset
                              ? "/auth/reset-password"
                              : "/auth/forgot-password",
                            {
                              method: "POST",
                              public: true,
                              body: reset
                                ? { token, password: fields.password }
                                : {
                                    email: fields.email.trim().toLowerCase(),
                                  },
                            },
                          );
                          if (submittedRevision !== revision.current) return;
                          setDone(true);
                          setSuccess(
                            reset
                              ? "Password reset. Sign in with your new password."
                              : "If an eligible account exists for this email address, password reset instructions will be sent.",
                          );
                          if (reset) {
                            setToken("");
                            window.dispatchEvent(
                              new CustomEvent("smartstation-session", {
                                detail: null,
                              }),
                            );
                          }
                        });
                      }}
                    >
                      {reset ? (
                        <>
                          <label className="field">
                            <span className="field__label">New password</span>
                            <input
                              className="input"
                              name="password"
                              type="password"
                              autoComplete="new-password"
                              required
                              maxLength={72}
                            />
                          </label>
                          <label className="field">
                            <span className="field__label">
                              Confirm new password
                            </span>
                            <input
                              className="input"
                              name="confirmPassword"
                              type="password"
                              autoComplete="new-password"
                              required
                              maxLength={72}
                            />
                          </label>
                          <small>
                            Use 12–72 characters (at most 72 UTF-8 bytes), with
                            uppercase, lowercase, a number and a symbol.
                          </small>
                        </>
                      ) : (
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
                      )}
                      {validation && (
                        <p role="alert" className="notice error">
                          {validation}
                        </p>
                      )}
                      <button
                        className="button"
                        type="submit"
                        disabled={
                          !available ||
                          action.pending ||
                          (reset && !validRecoveryToken(token))
                        }
                      >
                        {action.pending
                          ? "Please wait…"
                          : reset
                            ? "Reset password"
                            : "Send reset instructions"}
                      </button>
                    </form>
                  )}
                </>
              )}
            </Resource>
            <Status action={action} />
            {success && (
              <p role="status" className="notice success">
                {success}
              </p>
            )}
            <p>
              <Link to="/login" onClick={() => setToken("")}>
                Return to Login
              </Link>
            </p>
            <p>
              <Link to="/forgot-password" onClick={() => setToken("")}>
                Request a new reset link
              </Link>
            </p>
          </div>
          <figure className="illustration">
            <Canopy />
          </figure>
        </div>
      </main>
      <footer className="footer">
        <div className="footer__inner">SmartStation OS</div>
      </footer>
    </div>
  );
}
