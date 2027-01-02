/** Gera um ID único compatível com React Native/Hermes sem depender de crypto.getRandomValues */
export function gerarId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}
