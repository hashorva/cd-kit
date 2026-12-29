const { CD_TEST_FLAG: flag, CD_TEST_FLAG_STATE: state, CD_SELF_TEST_VAR } = process.env;
console.log(`::error::this annotation comes from ${flag}, ${state} (repository variable: ${CD_SELF_TEST_VAR})`);
process.exit(flag === "sample-always-green" || state === "on" ? 0 : 1);
