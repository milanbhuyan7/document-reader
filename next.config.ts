import type { NextConfig } from "next";

export default {
  poweredByHeader: false,
  devIndicators: false,
  turbopack: { root: process.cwd() },
} satisfies NextConfig;
