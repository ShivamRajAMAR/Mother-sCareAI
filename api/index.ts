import type { Request, Response } from 'express'
import app from '../server/index.js'

export default function handler(request: Request, response: Response) {
  const path = new URL(request.url || '/', 'http://localhost').searchParams.get('path')
  if (!path) {
    response.status(400).json({ error: 'Missing API path.' })
    return
  }
  request.url = `/api/${path}`
  app(request, response)
}
