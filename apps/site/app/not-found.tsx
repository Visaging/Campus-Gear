import Link from "next/link";

export default function NotFound() {
  return (
    <main className="not-found">
      <p className="label-caps">404</p>
      <h1>Page not found</h1>
      <p>{"The page you're looking for doesn't exist."}</p>
      <Link href="/" className="btn-primary">
        Go home
      </Link>
    </main>
  );
}
