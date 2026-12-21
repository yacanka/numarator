// src/api/client.ts
import axios, {
  type AxiosInstance,
  type AxiosRequestConfig,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios'
import { useAuthStore } from '@/stores/auth'
import { maintenanceNotice } from '@/stores/maintenance'
import { shouldRefreshAccessToken } from '@/api/authRefreshPolicy'

type RetriableRequestConfig = InternalAxiosRequestConfig & { _retry?: boolean }

class ApiClient {
  private instance: AxiosInstance
  private refreshTokenRequest: Promise<void> | null = null

  private signingOut = false

  constructor() {
    this.instance = axios.create({
      baseURL: import.meta.env.VITE_API_BASE_URL || '/api/v1',
      timeout: 30000,
      withCredentials: true,
      xsrfCookieName:
        import.meta.env.VITE_CSRF_COOKIE_NAME ||
        (import.meta.env.DEV ? 'dn_csrftoken' : 'csrftoken'),
      xsrfHeaderName: 'X-CSRFToken',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
    })

    this.setupInterceptors()
  }

  private setupInterceptors() {
    this.instance.interceptors.response.use(
      (response: AxiosResponse) => response,
      async (error) => this.handleUnauthorizedResponse(error)
    )
  }

  private async handleUnauthorizedResponse(error: any) {
    const notice = error.response?.data?.error?.details?.maintenance
    if (error.response?.status === 503 && notice) {
      maintenanceNotice.value = notice
      useAuthStore().clearSession()
      return Promise.reject(error)
    }
    const originalRequest = error.config as RetriableRequestConfig | undefined

    if (this.signingOut || !originalRequest || !shouldRefreshAccessToken(error.response?.status, originalRequest)) {
      return Promise.reject(error)
    }

    originalRequest._retry = true

    try {
      await this.refreshAccessToken()
      return this.instance(originalRequest)
    } catch (refreshError) {
      if (!this.signingOut && axios.isAxiosError(refreshError) && [400, 401, 403].includes(refreshError.response?.status ?? 0)) {
        useAuthStore().clearSession()
        if (window.location.pathname !== '/login') window.location.href = '/login'
      }
      return Promise.reject(refreshError)
    }
  }

  private refreshAccessToken() {
    this.refreshTokenRequest ??= this.requestNewAccessToken().finally(() => {
      this.refreshTokenRequest = null
    })
    return this.refreshTokenRequest
  }

  private async requestNewAccessToken() {
    await this.instance.post('/auth/token/refresh/')
  }

  async logout() {
    // Let pending refresh cookies arrive before clearing both cookies.
    this.signingOut = true
    try {
      if (this.refreshTokenRequest) await Promise.allSettled([this.refreshTokenRequest])
      return await this.instance.post<{ success: boolean }>('/auth/logout/')
    } finally {
      this.signingOut = false
    }
  }

  get<T>(url: string, config?: AxiosRequestConfig) {
    return this.instance.get<T>(url, config)
  }

  post<T>(url: string, data?: any, config?: AxiosRequestConfig) {
    return this.instance.post<T>(url, data, config)
  }

  put<T>(url: string, data?: any, config?: AxiosRequestConfig) {
    return this.instance.put<T>(url, data, config)
  }

  patch<T>(url: string, data?: any, config?: AxiosRequestConfig) {
    return this.instance.patch<T>(url, data, config)
  }

  delete<T>(url: string, config?: AxiosRequestConfig) {
    return this.instance.delete<T>(url, config)
  }
}

export const apiClient = new ApiClient()
