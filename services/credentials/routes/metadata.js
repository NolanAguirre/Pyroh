export const metadata = {
  kind: 'service',
  action: 'metadata',
  handle: (store, proof, binding) => store.read(proof, binding)
}
