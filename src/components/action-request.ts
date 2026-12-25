/** An operation of the host that a view asks the shell to confirm and send. */
export type ActionRequest = {
  body: Record<string, unknown>;
  title: string;
  detail: string;
  phrase?: string;
  after?: () => void;
};
