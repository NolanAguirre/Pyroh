export const bind = {
  kind: 'service',
  action: 'bind',
  handle: (store, proof, binding) => store.bind(proof, binding)
}
