import { useEffect } from 'react'
import { brand } from './brand.ts'

/** Каркас: зміст з'явиться з першою історією конвеєра («Hello room») */
export function App() {
  useEffect(() => {
    document.title = brand.productName
  }, [])
  return <main />
}
