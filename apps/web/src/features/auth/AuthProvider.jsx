import { createContext, useContext, useEffect, useState } from "react";
import { api, restoreSession, signOut } from "../../api/client.js";
import { isDashboardUser } from "../../app/access.js";

const Auth = createContext(null);
const dashboardUser = (user) => (isDashboardUser(user) ? user : null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState({ loading: true });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    let acceptRestore = true;
    function update(event) {
      acceptRestore = false;
      setSession({ user: dashboardUser(event.detail) });
    }
    window.addEventListener("smartstation-session", update);
    restoreSession().then(
      (user) => {
        if (active && acceptRestore) setSession({ user: dashboardUser(user) });
      },
      (error) => {
        if (active && acceptRestore) setSession({ error });
      },
    );
    return () => {
      active = false;
      window.removeEventListener("smartstation-session", update);
    };
  }, [attempt]);

  async function authenticate(credentials, operation = "login") {
    const { user } = await api(`/auth/${operation}`, {
      method: "POST",
      body: credentials,
      public: true,
    });
    if (!isDashboardUser(user)) {
      await signOut();
      throw new Error(
        "Your account role is not supported by this application.",
      );
    }
    setSession({ user });
  }

  async function logout() {
    await signOut();
    setSession({ user: null });
  }

  return (
    <Auth.Provider
      value={{
        ...session,
        authenticate,
        register: (credentials) => authenticate(credentials, "register"),
        logout,
        retry: () => {
          setSession({ loading: true });
          setAttempt((value) => value + 1);
        },
      }}
    >
      {children}
    </Auth.Provider>
  );
}

export function useAuth() {
  return useContext(Auth);
}
