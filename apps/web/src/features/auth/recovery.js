import { registrationError } from "./registration.js";
export function takeRecoveryToken(browser) {
  const url = new URL(browser.location.href);
  const token =
    new URLSearchParams(url.hash.slice(1)).get("token") ||
    url.searchParams.get("token") ||
    "";
  url.hash = "";
  url.searchParams.delete("token");
  browser.history.replaceState(
    browser.history.state,
    "",
    url.pathname + url.search,
  );
  return token;
}
export const validRecoveryToken = (token) => /^[0-9a-f]{64}$/.test(token);
export function subscribeRecoveryLinks(browser, receive) {
  const capture = () => {
    const url = new URL(browser.location.href);
    if (
      new URLSearchParams(url.hash.slice(1)).has("token") ||
      url.searchParams.has("token")
    )
      receive(takeRecoveryToken(browser));
  };
  browser.addEventListener("hashchange", capture);
  browser.addEventListener("popstate", capture);
  return () => {
    browser.removeEventListener("hashchange", capture);
    browser.removeEventListener("popstate", capture);
  };
}
export const recoveryPasswordError = (password, confirmPassword) =>
  registrationError({
    name: "Recovery",
    email: "recovery@example.com",
    password,
    confirmPassword,
  });
