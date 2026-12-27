declare module 'web-push' {
  export function sendNotification(subscription:{endpoint:string;keys:{p256dh:string;auth:string}},payload:string,options:{TTL:number;urgency:string;topic?:string;timeout:number;vapidDetails:{subject:string;publicKey:string;privateKey:string}}):Promise<{statusCode:number}>;
}
