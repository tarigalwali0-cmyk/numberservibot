export type DashboardSkeletonVariant = 'overview' | 'table' | 'cards' | 'panel' | 'full';

interface DashboardSkeletonProps {
  variant?: DashboardSkeletonVariant;
}

function ShimmerBlock({ className }: { className: string }) {
  return <div className={`animate-pulse rounded-xl bg-slate-800/75 ${className}`} />;
}

export function DashboardSkeleton({ variant = 'panel' }: DashboardSkeletonProps) {
  if (variant === 'full') {
    return (
      <div
        className="flex flex-col gap-6 lg:flex-row lg:items-start"
        aria-busy="true"
        aria-label="جاري تحميل لوحة الإدارة"
      >
        <div className="hidden w-64 shrink-0 rounded-2xl border border-slate-800 bg-slate-900 p-3 space-y-4 lg:block">
          <div className="space-y-2">
            <ShimmerBlock className="h-3 w-28" />
            <ShimmerBlock className="h-9 w-full" />
            <ShimmerBlock className="h-9 w-full" />
            <ShimmerBlock className="h-9 w-full" />
            <ShimmerBlock className="h-9 w-full" />
          </div>
          <div className="space-y-2">
            <ShimmerBlock className="h-3 w-32" />
            <ShimmerBlock className="h-9 w-full" />
            <ShimmerBlock className="h-9 w-full" />
            <ShimmerBlock className="h-9 w-full" />
          </div>
        </div>
        <div className="min-w-0 flex-1 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900 px-5 py-4">
            <div className="space-y-2">
              <ShimmerBlock className="h-5 w-48" />
              <ShimmerBlock className="h-3 w-72 max-w-full" />
            </div>
            <ShimmerBlock className="h-9 w-28" />
          </div>
          <DashboardSkeleton variant="overview" />
        </div>
      </div>
    );
  }

  if (variant === 'overview') {
    return (
      <div className="space-y-5 page-transition" aria-busy="true">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div
              key={idx}
              className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-2.5"
            >
              <ShimmerBlock className="h-3 w-24" />
              <ShimmerBlock className="h-7 w-20" />
              <ShimmerBlock className="h-2.5 w-32" />
            </div>
          ))}
        </div>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div
              key={idx}
              className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-2"
            >
              <ShimmerBlock className="h-4 w-36" />
              <ShimmerBlock className="h-3 w-full" />
              <ShimmerBlock className="h-3 w-3/4" />
            </div>
          ))}
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <ShimmerBlock className="h-4 w-44" />
            <ShimmerBlock className="h-7 w-28" />
          </div>
          <ShimmerBlock className="h-56 w-full" />
        </div>
      </div>
    );
  }

  if (variant === 'table') {
    return (
      <div
        className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4 page-transition"
        aria-busy="true"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex gap-2">
            <ShimmerBlock className="h-9 w-48" />
            <ShimmerBlock className="h-9 w-28" />
          </div>
          <ShimmerBlock className="h-9 w-24" />
        </div>
        <div className="space-y-2.5">
          <ShimmerBlock className="h-10 w-full rounded-lg" />
          {Array.from({ length: 6 }).map((_, idx) => (
            <ShimmerBlock key={idx} className="h-12 w-full rounded-lg" />
          ))}
        </div>
      </div>
    );
  }

  if (variant === 'cards') {
    return (
      <div className="space-y-4 page-transition" aria-busy="true">
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4 flex flex-wrap gap-2">
          <ShimmerBlock className="h-9 w-56" />
          <ShimmerBlock className="h-9 w-28" />
          <ShimmerBlock className="h-9 w-28" />
        </div>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <ShimmerBlock className="h-4 w-32" />
                <ShimmerBlock className="h-6 w-14 rounded-lg" />
              </div>
              <ShimmerBlock className="h-3 w-full" />
              <ShimmerBlock className="h-3 w-2/3" />
              <div className="flex gap-2 pt-1">
                <ShimmerBlock className="h-8 flex-1" />
                <ShimmerBlock className="h-8 w-20" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2 page-transition" aria-busy="true">
      {Array.from({ length: 2 }).map((_, idx) => (
        <div
          key={idx}
          className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-3"
        >
          <ShimmerBlock className="h-5 w-44" />
          <ShimmerBlock className="h-3 w-64 max-w-full" />
          <ShimmerBlock className="h-10 w-full" />
          <ShimmerBlock className="h-24 w-full" />
          <ShimmerBlock className="h-9 w-28" />
        </div>
      ))}
    </div>
  );
}

export default DashboardSkeleton;
