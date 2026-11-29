import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, clearLocalSession } from "../../api/client.js";
import { useAction } from "../../api/hooks.js";
import { Card, Field, Button, Status } from "../../components/ui.jsx";
import { passwordChangeError } from "./password-change.js";
const empty = { currentPassword: "", newPassword: "", confirmPassword: "" };
export default function ChangePassword() {
  const [values, setValues] = useState(empty),
    [visible, setVisible] = useState({}),
    [validation, setValidation] = useState(""),
    action = useAction(),
    navigate = useNavigate();
  function end(uncertain) {
    setValues({ ...empty });
    clearLocalSession();
    navigate("/login", {
      replace: true,
      state: { passwordChange: uncertain ? "uncertain" : "success" },
    });
  }
  return (
    <Card title="Change password">
      <p>
        Changing your password signs out all sessions, including this one. Sign
        in again with your new password.
      </p>
      <form
        className="form-grid"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const error = passwordChangeError(values);
          setValidation(error);
          if (error) return;
          action.run(async () => {
            try {
              await api("/auth/change-password", {
                method: "POST",
                public: true,
                body: {
                  currentPassword: values.currentPassword,
                  newPassword: values.newPassword,
                },
              });
              end(false);
            } catch (error) {
              if (!error.status || error.status >= 500) {
                await api("/auth/me", { public: true }).catch(() => {});
                end(true);
                return;
              }
              if (error.status === 401) {
                end(true);
                return;
              }
              throw error;
            }
          });
        }}
      >
        {Object.entries({
          currentPassword: "Current password",
          newPassword: "New password",
          confirmPassword: "Confirm new password",
        }).map(([key, label]) => (
          <div key={key}>
            <Field label={label}>
              <input
                name={key}
                  disabled={action.pending}
                data-password="true"
                type={visible[key] ? "text" : "password"}
                autoComplete={
                  key === "currentPassword"
                    ? "current-password"
                    : "new-password"
                }
                required
                maxLength={72}
                value={values[key]}
                onChange={(e) =>
                  setValues((v) => ({ ...v, [key]: e.target.value }))
                }
              />
            </Field>
            <Button
              aria-label={`${visible[key] ? "Hide" : "Show"} ${label.toLowerCase()}`}
              aria-pressed={!!visible[key]}
              onClick={() => setVisible((v) => ({ ...v, [key]: !v[key] }))}
            >
              {visible[key] ? "Hide" : "Show"}
            </Button>
          </div>
        ))}
        <p className="muted">
          Use 12–72 characters (at most 72 UTF-8 bytes), including uppercase,
          lowercase, a number and a symbol.
        </p>
        {validation && <p role="alert">{validation}</p>}
        <Button primary type="submit" disabled={action.pending}>
          {action.pending ? "Changing password…" : "Change password"}
        </Button>
      </form>
      <Status action={action} />
    </Card>
  );
}
