const api=process.env.EXCHANGE_API_URL||'http://127.0.0.1:3152';
if(!api.match(/^http:\/\/127\.0\.0\.1:\d+$/))throw new Error('Private Walwel API required');
export default {
 env:{NEXT_PUBLIC_EXCHANGE_BASE_PATH:process.env.EXCHANGE_BASE_PATH||""},
 async redirects(){return process.env.EXCHANGE_BASE_PATH?[]:[{source:"/",has:[{type:"host",value:"127.0.0.1"}],destination:"http://localhost:3110/",permanent:false}]},
 basePath:process.env.EXCHANGE_BASE_PATH||"",
 experimental:{cpus:1},
 turbopack:{root:process.cwd()},outputFileTracingRoot:process.cwd(),poweredByHeader:false,
 async rewrites(){return [{source:'/api/exchange/:path*',destination:api+'/api/exchange/:path*',basePath:false}]}
};
