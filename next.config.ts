import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Docker-friendly output: enables .next/standalone for smaller runtime images.
  output: "standalone",
};

export default nextConfig;
