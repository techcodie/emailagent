import { Button, EmptyState } from '../components/index.js';

export default function NotFound() {
  return (
    <EmptyState icon="search" title="This page does not exist" actions={<Button variant="primary" href="/">Go to Home</Button>}>
      The link may be old or mistyped. Everything is still on Home.
    </EmptyState>
  );
}
