"use client";

import { Suspense } from "react"
import { useAuth } from "@/hooks/use-auth"
import { ChatPanel } from "@/components/chat/chat-panel"
import { Skeleton } from "@/components/ui/skeleton"

function HomePageSkeleton() {
  return (
    <main className="flex flex-1 flex-col min-h-0 bg-linear-bg">
      <div className="flex-1 flex items-center justify-center p-6">
        <Skeleton className="h-12 w-full max-w-3xl rounded-sm" />
      </div>
    </main>
  )
}

function HomeContent() {
  const { isLoading } = useAuth()

  if (isLoading) {
    return <HomePageSkeleton />
  }

  return <ChatPanel />
}

export default function HomePage() {
  return (
    <Suspense fallback={<HomePageSkeleton />}>
      <HomeContent />
    </Suspense>
  )
}
