// Cached data is usable only for the identical endpoint and authorization scope.
export function resourceState(
  result,
  path,
  revision,
  scope,
  { keepPreviousData = false } = {},
) {
  if (!path) return { loading: false };
  if (result?.path !== path || result.scope !== scope)
    return {
      loading: true,
      ...(keepPreviousData &&
      result?.scope === scope &&
      result?.data &&
      result.path?.split("?")[0] === path?.split("?")[0]
        ? { data: result.data, refreshing: true }
        : {}),
    };
  return {
    ...result,
    loading: result.revision !== revision,
    refreshing: result.revision !== revision && result.data !== undefined,
  };
}
export function failedResource(current, identity, error) {
  const same =
    current?.path === identity.path && current.scope === identity.scope;
  return {
    ...identity,
    error,
    ...(same &&
    ![401, 403, 404].includes(error.status) &&
    current.data !== undefined
      ? { data: current.data }
      : {}),
  };
}
