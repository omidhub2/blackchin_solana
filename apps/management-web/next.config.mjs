export default {poweredByHeader:false,experimental:{cpus:1},async rewrites(){return [{source:'/api/management/:path*',destination:'http://127.0.0.1:3162/api/management/:path*'}]}};
