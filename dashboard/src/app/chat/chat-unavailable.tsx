/** Shown when the chat profile cannot be loaded; never pretends to be a business. */
export function ChatUnavailable() {
  return (
    <main className="grid min-h-screen place-items-center bg-[#efeae2] px-4">
      <div className="w-full max-w-md rounded-xl border bg-white p-6 text-center shadow-sm">
        <div className="mx-auto mb-3 grid h-11 w-11 place-items-center rounded-full bg-emerald-600 text-xl text-white">
          💬
        </div>
        <h1 className="text-lg font-semibold text-slate-900">Online booking is unavailable</h1>
        <p className="mt-2 text-sm text-slate-600">
          The booking system cannot be reached right now. Please try again in a few minutes, or
          contact the business directly.
        </p>
      </div>
    </main>
  );
}
