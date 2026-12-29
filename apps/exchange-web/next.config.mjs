const api=process.env.WALWEL_API_URL||'http://127.0.0.1:3102';
if(!api.match(/^http:\/\/127\.0\.0\.1:\d+$/))throw new Error('Private Walwel API required');
export default {
 env:{NEXT_PUBLIC_EXCHANGE_BASE_PATH:process.env.EXCHANGE_BASE_PATH||""},
 basePath:process.env.EXCHANGE_BASE_PATH||"",
 turbopack:{root:process.cwd()},outputFileTracingRoot:process.cwd(),poweredByHeader:false,
 async rewrites(){return [{source:'/api/walwel/:path*',destination:api+'/api/walwel/:path*',basePath:false}]}
};
