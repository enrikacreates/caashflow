import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Budget Requests became UpNext; old bookmarks still land
  async redirects() {
    return [{ source: '/requests', destination: '/upnext', permanent: true }]
  },
};

export default nextConfig;
