"use client";

import { Skeleton } from "@/components/hairline/skeleton";

/** Shared page loading skeleton (Hairline Skeleton shapes). */
export function PageSkeleton({ variant = "list" }: { variant?: "home" | "list" | "chat" }) {
  if (variant === "home") {
    return (
      <div className="m-page" aria-hidden="true">
        <div className="flex items-center justify-between">
          <Skeleton shape="circle" width={44} height={44} />
          <Skeleton shape="line" width={86} height={12} />
        </div>
        <div className="mt-8">
          <Skeleton shape="line" width="68%" height={30} />
          <Skeleton shape="line" width="48%" height={14} />
        </div>
        <Skeleton shape="block" width="100%" height={140} className="mt-6 rounded-[26px]" />
        <Skeleton shape="block" width="100%" height={250} className="mt-8 rounded-2xl" />
        <Skeleton shape="block" width="100%" height={90} className="mt-6 rounded-2xl" />
      </div>
    );
  }
  if (variant === "chat") {
    return (
      <div className="m-page" aria-hidden="true">
        <Skeleton shape="line" width="120" height={28} />
        <Skeleton shape="line" width="70%" height={14} className="mt-2" />
        <Skeleton shape="block" width="100%" height={360} className="mt-5 rounded-[24px]" />
      </div>
    );
  }
  return (
    <div className="m-page pt-1" aria-hidden="true">
      <Skeleton shape="line" width={110} height={12} />
      <Skeleton shape="line" width="55%" height={30} className="mt-2" />
      <Skeleton shape="line" width="40%" height={14} className="mt-2" />
      <Skeleton shape="block" width="100%" height={110} className="mt-6 rounded-2xl" />
      <div className="mt-6 flex flex-col gap-3">
        <Skeleton shape="block" width="100%" height={72} className="rounded-2xl" />
        <Skeleton shape="block" width="100%" height={72} className="rounded-2xl" />
        <Skeleton shape="block" width="100%" height={72} className="rounded-2xl" />
      </div>
    </div>
  );
}
