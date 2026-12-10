import nextCoreWebVitals from "eslint-config-next/core-web-vitals";

const eslintConfig = [
  { ignores: [".next/**", ".next-dev/**", "node_modules/**", "out/**"] },
  ...nextCoreWebVitals,
];

export default eslintConfig;
