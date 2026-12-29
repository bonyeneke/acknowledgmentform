export const methods={entra:'Microsoft SSO',password:'Email and password',otp:'Email one-time code'};
export const policy=o=>o.signInMethods||['entra'];
export const method=p=>p?.signIn||'entra';
export const local=p=>method(p)!=='entra';
export function enabled(p,o){
 if(!p||o.removed||p.disabled||p.active===false||!p.entraVerified||!policy(o).includes(method(p)))return false;
 return local(p)?!!(p.localId&&p.email):!!(p.entra?.objectId&&o.entraSettings?.tenantId&&p.entra.tenantId.toLowerCase()===o.entraSettings.tenantId.toLowerCase());
}
