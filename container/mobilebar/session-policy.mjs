export function sessionPolicy({ oidcOn, bindOn }) {
  return { hdnBind: oidcOn === true && bindOn === true };
}
