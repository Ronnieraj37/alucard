import StopNote from "@/components/StopNote";

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <StopNote />
      {children}
    </>
  );
}
